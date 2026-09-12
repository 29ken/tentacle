"""What we have put at the transcription provider and not yet taken back.

The retraction in ``transcribe._gladia_transcribe`` runs in a ``finally``, which
covers every way a lesson can end except one: the process itself ending. Fargate
Spot reclaims a task with a SIGTERM and a short drain; a lesson mid-poll at that
moment leaves its audio and its transcript at Gladia, and — because nothing had
written the ids down — nothing could ever go back for them. That single case was
the asterisk on "deleted after processing".

This is the ledger that removes the asterisk. Every URL the provider hands us is
written here the moment we have it, before it is used, and deleted only when a
DELETE has been confirmed. Anything still here belongs to a process that died, or
to a DELETE the provider refused, and ``transcribe.sweep_provider_leftovers``
goes back for it — at boot, and on every new job, since boot on this deployment
can be weeks apart.

Never raises into the lesson. A ledger write that fails is logged as exactly what
it is — a copy we would not be able to find after a crash — and the lesson goes on;
failing a paid transcription because bookkeeping hiccupped would be the worse
outcome. No lessons DB configured means no ledger, which is the pre-existing
situation, not a new hole.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from . import db as ldb

log = logging.getLogger("tentacle")


def _utcnow_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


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


def outstanding(limit: int = 200) -> list[tuple[str, str | None, str]]:
    """Everything recorded and not yet released: (url, job_id, created_at), oldest first."""
    if not ldb.configured():
        return []
    conn = ldb.connect()
    try:
        rows = conn.execute(
            "SELECT url, job_id, created_at FROM provider_objects ORDER BY created_at LIMIT ?",
            (limit,),
        ).fetchall()
        return [(r["url"], r["job_id"], r["created_at"]) for r in rows]
    finally:
        conn.close()
