"""What we have put at the transcription provider and not yet taken back.

The retraction in ``transcribe._gladia_transcribe`` runs in a ``finally``, which
covers every way a lesson can end except one: the process itself ending. Fargate
Spot reclaims a task with a SIGTERM and a short drain; a lesson mid-poll at that
moment leaves its audio and its transcript at Gladia, and — because nothing had
written the ids down — nothing could ever go back for them. That single case was
the asterisk on "deleted after processing".

This is the ledger that removes the asterisk. Every URL the provider hands us is
written here the moment we have it, before it is used, and deleted only when a
DELETE has been confirmed. So at any instant the ledger holds two kinds of row:
the objects of lessons that are being worked on RIGHT NOW, and the leftovers of a
process that died or a DELETE the provider refused. Only the second kind is the
sweep's to take back, and the two are told apart by age (see
``transcribe.sweep_provider_leftovers``): a live lesson's objects can be no older
than the transcription's own bounded run, so anything older is orphaned. The
sweep used to take every row, which — with three lessons allowed in flight — had
one player's submit delete the audio and transcript of another's lesson mid-poll.

A DELETE the provider refuses stays on the books and is retried, but not on every
sweep for ever: each refusal pushes the row's ``next_try_at`` out, doubling from
ten minutes to a day, so a permanently refused object (a URL on a host the key
must not go to, an endpoint that answers 405) costs one request a day rather than
one per lesson, and cannot crowd the fresh leftovers behind it out of the batch.

Never raises into the lesson. A ledger write that fails is logged as exactly what
it is — a copy we would not be able to find after a crash — and the lesson goes on;
failing a paid transcription because bookkeeping hiccupped would be the worse
outcome. No lessons DB configured means no ledger, which is the pre-existing
situation, not a new hole.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from . import db as ldb

log = logging.getLogger("tentacle")

# The retry ladder for a refused DELETE: 10 min, 20, 40, … capped at a day.
_BACKOFF_FIRST = timedelta(minutes=10)
_BACKOFF_CAP = timedelta(hours=24)


def _iso(at: datetime) -> str:
    return at.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _utcnow_iso() -> str:
    return _iso(datetime.now(timezone.utc))


def iso_seconds_ago(seconds: float) -> str:
    """The ledger's timestamp for ``seconds`` ago — the shape ``created_at`` is
    written in, so the sweep's age cut compares like with like."""
    return _iso(datetime.now(timezone.utc) - timedelta(seconds=seconds))


def remember(url: str, job_id: str | None = None) -> None:
    """Record that ``url`` exists at the provider. Idempotent."""
    if not url or not ldb.configured():
        return
    try:
        conn = ldb.connect()
        try:
            conn.execute(
                "INSERT INTO provider_objects (url, job_id, created_at) VALUES (?, ?, ?) "
                "ON CONFLICT (url) DO NOTHING",
                (url, job_id, _utcnow_iso()),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001 - bookkeeping must not fail the lesson
        log.warning(
            "could not record a provider object (%s) — if this process dies before "
            "cleanup, that copy will not be found later", e)


def release(url: str) -> None:
    """The provider has confirmed it no longer holds ``url``."""
    if not url or not ldb.configured():
        return
    try:
        conn = ldb.connect()
        try:
            conn.execute("DELETE FROM provider_objects WHERE url = ?", (url,))
            conn.commit()
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001
        log.warning("could not clear a provider object from the ledger (%s) — the "
                    "sweep will retry a DELETE the provider has already honoured", e)


def defer(url: str) -> None:
    """The provider refused (or could not be asked): push the next try out.

    Doubles from ten minutes per refusal, capped at a day, so the sweep keeps coming
    back for a transient refusal quickly and for a permanent one rarely. Failing to
    record the deferral only means the row is tried again on the next sweep — the
    behaviour before there was a ladder — so it is logged and swallowed like every
    other ledger write.
    """
    if not url or not ldb.configured():
        return
    try:
        conn = ldb.connect()
        try:
            row = conn.execute(
                "SELECT attempts FROM provider_objects WHERE url = ?", (url,)
            ).fetchone()
            if row is None:
                return
            attempts = int(row["attempts"] or 0) + 1
            wait = min(_BACKOFF_FIRST * (2 ** (attempts - 1)), _BACKOFF_CAP)
            conn.execute(
                "UPDATE provider_objects SET attempts = ?, next_try_at = ? WHERE url = ?",
                (attempts, _iso(datetime.now(timezone.utc) + wait), url),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001
        log.warning("could not record a refused provider delete (%s) — it will be "
                    "retried on the next sweep", e)


def outstanding(limit: int = 200, older_than: str | None = None,
                ) -> list[tuple[str, str | None, str]]:
    """Everything recorded, not yet released, and due: (url, job_id, created_at),
    oldest first.

    ``older_than`` (a ledger timestamp) excludes rows recorded since then — the
    sweep passes the age past which no live lesson can still be using an object.
    Rows a refused DELETE has deferred are excluded until their ``next_try_at``.
    Without a cut every row that is due is returned, which is what the tests of a
    lesson's own bookkeeping want to see.
    """
    if not ldb.configured():
        return []
    where = ["(next_try_at IS NULL OR next_try_at <= ?)"]
    params: list[object] = [_utcnow_iso()]
    if older_than is not None:
        where.append("created_at < ?")
        params.append(older_than)
    params.append(limit)
    conn = ldb.connect()
    try:
        rows = conn.execute(
            "SELECT url, job_id, created_at FROM provider_objects "
            f"WHERE {' AND '.join(where)} ORDER BY created_at LIMIT ?",
            tuple(params),
        ).fetchall()
        return [(r["url"], r["job_id"], r["created_at"]) for r in rows]
    finally:
        conn.close()
