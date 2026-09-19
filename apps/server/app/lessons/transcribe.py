"""Transcription adapter. Default provider: Gladia (100+ languages, native
code-switching, custom vocabulary). Swappable by ``TENTACLE_LESSON_TRANSCRIBER``.

The provider is a thin function ``transcribe(audio, filename) -> Transcript``.
Missing key raises ``TranscriptionUnavailable`` (a clean 503 upstream), never a
crash. Network/format problems raise ``TranscriptionError`` (a 400/502 upstream).

The provider's copy is retracted as we go. A lesson is two people talking, one of
them usually a child, so the audio and the transcript are DELETEd from Gladia the
moment this function has what it needs — see ``_forget``. Anything held there is
outside every erasure path this server has: ``DELETE /me`` clears five databases
and S3 and answers ``{"deleted": true}``, and it cannot reach a third party's
copy. Not keeping one is the only version of that promise we can keep.

The one way the ``finally`` cannot run is the process itself ending: the worker is
a daemon thread and ``main.py``'s lifespan has no drain, so an ECS task
replacement kills it mid-poll. That case is covered by the ledger in
``retention.py`` — both URLs are written down before they are used and struck
only when the DELETE is confirmed — and by ``sweep_provider_leftovers`` below,
which goes back for what a dead process left. The sweep has one rule that
matters: it takes only objects OLDER than a live transcription can be
(``_LIVE_GRACE_S``), because the ledger also holds the objects of lessons being
worked on right now, and three of those may be in flight at once. Anything this
product says publicly about deletion has to be true of the crashed case too, and
with the ledger it is.
"""

from __future__ import annotations

import logging
import math
import os
import time
from urllib.parse import quote, urlsplit

import httpx

from ..llm import AllProvidersFailed, Attempt, Result, call_llm, describe_cause
from . import retention
from .glossary import STRING_TERMS
from .model import Transcript, TranscriptSegment

GLADIA_BASE = "https://api.gladia.io/v2"
# The hosts a URL out of a provider response body may name — the one place the
# provider's identity is written down. Every URL this module uses after the upload
# (the transcription request's audio_url, the poll's result_url, both DELETEs) comes
# out of a response body, and each of those requests carries the API key in a
# header, so the host is checked against this set rather than trusted. It is also
# the deletion promise: an upload that lands anywhere else is a copy the cleanup
# below will never send the key to, so it is refused up front rather than
# transcribed (see ``_gladia_transcribe``). If Gladia ever moves uploads to a CDN
# of its own, every lesson fails at that check until the new host is added here —
# one line, on purpose, because the alternative is a recording nobody can retract.
PROVIDER_HOSTS = frozenset({"api.gladia.io"})
GLADIA_ORIGIN = "https://api.gladia.io/"
# A lesson is long; give the async job real time but bound it.
_POLL_TIMEOUT_S = float(os.environ.get("TENTACLE_LESSON_POLL_TIMEOUT_S", "600"))
_POLL_INTERVAL_S = 3.0
_HTTP_TIMEOUT_S = 60.0
# Cleanup runs on the user's clock — inside the finally below, before this function
# returns, while the app counts down its own 8 minutes (apps/app/src/api/lessons.ts,
# LESSON_TIMEOUT_MS). Two hung DELETEs at the client's 60s budget would be 120s of
# it, enough to report a finished, paid lesson as "timed-out". Give them their own.
_CLEANUP_TIMEOUT_S = 10.0
# How old a ledger row has to be before the sweep may take it. A live lesson's
# objects are recorded before they are used and released after the poll, so their
# age is bounded by the run itself: the transcription request (twice, if a declared
# language is rejected and it degrades to auto), the poll budget, one more GET past
# the deadline, and the cleanup. Anything older than that belongs to a process that
# is gone or a DELETE that was refused — which is what the sweep exists for. Without
# this cut the sweep took every row, and a second lesson's submit deleted the first
# lesson's audio and transcript at the provider while it was still polling for them.
_LIVE_GRACE_S = _POLL_TIMEOUT_S + 4 * _HTTP_TIMEOUT_S + 2 * _CLEANUP_TIMEOUT_S
# How many leftovers one sweep takes back. Each is a network DELETE with its own
# 10 s budget, so a backlog is drained across sweeps rather than in one sitting.
_SWEEP_BATCH = 25


class TranscriptionUnavailable(RuntimeError):
    """No transcription provider is configured (missing API key)."""


class TranscriptionError(RuntimeError):
    """The provider rejected the audio or failed."""


def transcribe(audio: bytes, filename: str, on_progress=None, languages=None,
               job_id: str | None = None) -> Transcript:
    """Transcribe lesson audio via the configured provider.

    ``on_progress`` (optional) is called with a 0.0–1.0 fraction of estimated
    transcription completion while polling, so a caller can drive a live bar.
    ``languages`` (optional) is the teacher's declared lesson language(s) —
    ISO-639 codes that constrain detection (see ``_language_config``)."""
    provider = os.environ.get("TENTACLE_LESSON_TRANSCRIBER", "gladia").strip().lower()
    if provider != "gladia":
        raise TranscriptionUnavailable(f"unknown transcriber: {provider!r}")

    def run() -> Result:
        tr = _gladia_transcribe(audio, filename, on_progress, languages, job_id)
        # Gladia bills per audio-hour, not tokens → log the seconds as the cost driver.
        return Result(value=tr, cost_units=tr.duration_s)

    # One provider today; call_llm gives it the shared cost/latency/error logging and
    # falls through to a second Attempt automatically if one is ever added here.
    try:
        return call_llm("lesson-transcribe", [Attempt("gladia", "gladia@v2", run)]).value
    except AllProvidersFailed as e:
        # Preserve the underlying kind (Unavailable=503 vs Error=400/502) upstream,
        # but not its raw text: this message is stored on the job and returned to the
        # client verbatim (jobs.Job.public), and a provider error echoes the failing
        # request. describe_cause is the same scrub the AllProvidersFailed text gets.
        cause = e.__cause__
        kind = TranscriptionUnavailable if isinstance(cause, TranscriptionUnavailable) else TranscriptionError
        raise kind(describe_cause(cause) or str(e)) from e


def _language_config(languages) -> dict:
    """Gladia v2 ``language_config`` from the user's declared lesson languages.

    - none: detect freely, per utterance (a mixed lesson may switch languages).
    - one: force that language for the whole lesson (the API ignores
      code_switching in this case; sent false for clarity).
    - several (a multilingual teacher, up to 3 in the UI): per-utterance
      detection CONSTRAINED to that set — unconstrained code-switching picks
      from 100+ languages and mislabels utterances, which is what made
      mixed-language lessons transcribe badly.
    """
    langs = list(languages or [])
    return {"languages": langs, "code_switching": len(langs) != 1}


def _is_provider_url(url) -> bool:
    """Whether the API key may be sent to ``url``.

    Every URL this module uses after the upload comes out of a provider response
    body, so neither the host NOR the type is ours to assume: a body carrying
    ``{"audio_url": 12345}`` must not become an ``AttributeError`` thrown from
    inside a finally, replacing the real error and losing a paid transcript.
    """
    if not isinstance(url, str):
        return False
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    # Parsed, not prefix-matched: "https://api.gladia.io@evil.example/" starts with
    # the provider's name and is somebody else's host. The scheme is pinned too — the
    # key must not ride a plaintext URL even to the right host.
    return parts.scheme == "https" and (parts.hostname or "") in PROVIDER_HOSTS


def _host_of(url) -> str:
    """A URL's host, for a log line. Never the whole URL — these carry signed
    tokens, and a log is not the place to put one. The hostname alone, not the
    netloc: ``user:secret@host`` is a credential too, and a tampered reply that
    spells the provider's name as userinfo would otherwise log as the provider."""
    try:
        return urlsplit(str(url)).hostname or "?"
    except Exception:  # noqa: BLE001 - a log line must not raise either
        return "?"


def _forget(client: httpx.Client, headers: dict, url) -> bool:
    """Best-effort DELETE of something we put in the Gladia account.

    Erasure is the reason this exists. A lesson recording and its transcript are
    the most sensitive things this pipeline handles and they are the one copy no
    local delete can reach — ``DELETE /me`` clears our databases and S3 and then
    answers "deleted" while the provider still holds the audio. Deleting as we go
    means a retraction request has nothing left to chase.

    Never raises, and means it — not on the URL's host, not on its type. The lesson
    has already succeeded (or already failed) by the time this runs and a failed
    cleanup must not become the user's error. It must not become the user's TIMEOUT
    either, hence its own short budget rather than the client's 60 seconds.

    It does say when it fails, though. A refused DELETE, a body naming a host we
    won't send the key to, a 404 because the endpoint moved — each leaves a
    recording at the provider, and a promise nobody can check is not one. One
    warning line is the difference between an unverifiable claim and an observable
    one; it is the only signal there will ever be.

    Returns whether the provider no longer holds it — a 2xx, or a 404 (already
    gone) — so the caller can strike it from the ledger. False means it is still
    there and the sweep should come back for it.
    """
    if not url:
        return True
    log = logging.getLogger("tentacle")
    try:
        if not _is_provider_url(url):
            log.warning(
                "lesson cleanup refused a url that is not the provider's (host=%s) — "
                "the recording is still there", _host_of(url))
            return False
        r = client.delete(url, headers=headers, timeout=_CLEANUP_TIMEOUT_S)
        if r.status_code == 404:
            return True
        if r.status_code >= 400:
            log.warning(
                "lesson cleanup was refused by the provider (HTTP %s) — the recording "
                "is still there", r.status_code)
            return False
        return True
    except Exception as e:  # noqa: BLE001 - cleanup must never fail the transcription
        log.warning("lesson cleanup did not reach the provider: %s", describe_cause(e))
        return False


def leftovers_due() -> bool:
    """Is there anything for a sweep to do? One indexed SELECT, for the caller that
    must not start a sweep thread — or dial the provider — for an empty ledger."""
    return bool(retention.outstanding(limit=1, older_than=retention.iso_seconds_ago(_LIVE_GRACE_S)))


def sweep_provider_leftovers() -> int:
    """Go back for whatever the ledger says is still at the provider and orphaned.

    A lesson that was mid-poll when the process died left two objects behind and
    no thread to clean them up; a DELETE the provider refused left one. Both are in
    ``provider_objects`` — but so are the objects of every lesson being worked on
    right now, and those are NOT ours to take: only rows older than a live run can
    be (``_LIVE_GRACE_S``) are swept. Runs at boot and on every new job, off the
    request thread (see ``jobs._sweep_provider``), at most ``_SWEEP_BATCH`` rows a
    time. Returns how many were confirmed gone — worth logging, because a nonzero
    count is a copy that outlived its lesson and would have outlived it for ever
    before this existed. A DELETE the provider refuses is deferred (see
    ``retention.defer``) rather than retried on the very next sweep.

    Without an API key nothing can be deleted, so nothing is attempted and the
    ledger is left intact for a process that has one.
    """
    left = retention.outstanding(limit=_SWEEP_BATCH,
                                 older_than=retention.iso_seconds_ago(_LIVE_GRACE_S))
    if not left:
        return 0
    key = os.environ.get("GLADIA_API_KEY", "").strip()
    if not key:
        logging.getLogger("tentacle").warning(
            "%d provider object(s) are recorded as still at Gladia and there is no "
            "GLADIA_API_KEY to delete them with", len(left))
        return 0
    headers = {"x-gladia-key": key}
    gone = 0
    with httpx.Client(timeout=_CLEANUP_TIMEOUT_S) as client:
        for url, _job_id, _at in left:
            if _forget(client, headers, url):
                retention.release(url)
                gone += 1
            else:
                retention.defer(url)
    return gone


def _gladia_transcribe(audio: bytes, filename: str, on_progress=None, languages=None,
                       job_id: str | None = None) -> Transcript:
    key = os.environ.get("GLADIA_API_KEY", "").strip()
    if not key:
        raise TranscriptionUnavailable(
            "transcription is not configured on this server (set GLADIA_API_KEY)")
    headers = {"x-gladia-key": key}
    try:
        with httpx.Client(timeout=_HTTP_TIMEOUT_S) as client:
            # 1) upload the audio, get a short-lived URL to transcribe from.
            up = client.post(
                f"{GLADIA_BASE}/upload", headers=headers,
                files={"audio": (filename or "lesson.m4a", audio)},
            )
            up.raise_for_status()
            audio_url = up.json().get("audio_url")
            if not audio_url:
                raise TranscriptionError("upload returned no audio_url")
            # Written down BEFORE it is used: from here on a dead process would
            # otherwise leave a recording at the provider that nothing could name.
            retention.remember(audio_url, job_id)
            if not _is_provider_url(audio_url):
                # The upload landed somewhere this module will never send the key
                # to — a CDN the provider moved to, or a tampered reply — which
                # means the cleanup in the finally below could not retract it, and
                # the lesson would run on a copy outside every erasure path this
                # server has. So it does not run. Nothing has been billed yet (the
                # transcription request is what is charged, and it is not sent),
                # the error is a plain failure upstream so the take stays on the
                # device as pending and can be retried, and the log names the host
                # so the fix — adding it to PROVIDER_HOSTS once it is known to be
                # the provider's — is a one-line change with the evidence beside
                # it.
                #
                # The _forget below is NOT a network request. It runs the same
                # host check first and refuses before a client call is built, so
                # for an off-provider URL no DELETE leaves this process, ever: the
                # key rides the DELETE's headers, and sending it to a foreign host
                # to erase a copy would be a worse leak than the copy. What the
                # call buys is the warning line naming the host. The ledger row
                # written above is kept (release() runs only on a confirmed
                # delete), so the sweep re-asks — and is refused, out loud, at a
                # cadence that backs off to once a day — until PROVIDER_HOSTS is
                # updated or the row is dealt with by hand. That standing warning
                # is as far as the promise can be kept for a file that is not
                # where it should be.
                logging.getLogger("tentacle").warning(
                    "transcription upload landed off the provider host=%s "
                    "job_id=%s — the lesson was not sent for transcription",
                    _host_of(audio_url), job_id or "")
                if _forget(client, headers, audio_url):
                    retention.release(audio_url)
                raise TranscriptionError(
                    "the transcription provider stored the upload somewhere unexpected; "
                    "the lesson was not transcribed")

            # 2) request transcription. language_config is the CURRENT v2 schema —
            #    the legacy top-level detect_language/enable_code_switching flags
            #    are no longer in the API and were being silently ignored (mixed
            #    lessons got pinned to the first detected language). The string
            #    glossary rides along as custom vocabulary to rescue terms.
            def init(langs) -> httpx.Response:
                return client.post(
                    f"{GLADIA_BASE}/pre-recorded", headers=headers,
                    json={
                        "audio_url": audio_url,
                        "language_config": _language_config(langs),
                        "diarization": True,
                        "custom_vocabulary": STRING_TERMS,
                    },
                )

            # Everything from here is wrapped so the audio and the transcript are
            # retracted from the provider whichever way this ends — a good lesson, a
            # rejected language, a timeout, a dropped connection. The finally is the
            # whole retention story: nothing else in this system can delete them.
            result_url = ""
            try:
                req = init(languages)
                if languages and req.is_client_error:
                    # A declared language Gladia doesn't support (e.g. a well-formed
                    # ISO-639-2 code) must not fail the lesson after the audio is
                    # already uploaded — degrade to unconstrained auto-detect.
                    req = init(None)
                req.raise_for_status()
                started_body = req.json()
                result_url = started_body.get("result_url") or ""
                if not _is_provider_url(result_url):
                    # The poll GET below carries the API key in the same header the
                    # DELETE does, and this URL came out of a response body — so it
                    # gets the same check, at the point it is chosen rather than at
                    # the point it is used. A body naming somebody else's host does
                    # not become a request: poll the id we were given, at the origin
                    # we asked, which is where the result is anyway.
                    if result_url:
                        logging.getLogger("tentacle").warning(
                            "transcription result_url is not at the provider "
                            "(host=%s) — polling by id instead", _host_of(result_url))
                    result_url = (f"{GLADIA_BASE}/pre-recorded/"
                                  f"{quote(str(started_body.get('id') or ''), safe='')}")
                retention.remember(result_url, job_id)

                # 3) poll until done (Gladia processes asynchronously). Report an
                #    eased fraction as we wait — Gladia gives no true percentage, so
                #    this asymptotes toward ~0.95 with elapsed time (never 1.0 until
                #    the result actually lands).
                started = time.monotonic()
                deadline = started + _POLL_TIMEOUT_S
                while True:
                    r = client.get(result_url, headers=headers)
                    r.raise_for_status()
                    body = r.json()
                    status = body.get("status")
                    if status == "done":
                        if on_progress:
                            on_progress(1.0)
                        return _parse_gladia(body.get("result") or {})
                    if status == "error":
                        raise TranscriptionError(f"transcription failed: {body.get('error')}")
                    if time.monotonic() > deadline:
                        raise TranscriptionError("transcription timed out")
                    if on_progress:
                        on_progress(min(0.95, 1.0 - math.exp(-(time.monotonic() - started) / 45.0)))
                    time.sleep(_POLL_INTERVAL_S)
            finally:
                # The transcription first — it is what holds the words — then the
                # uploaded media. Both, because the upload survives the job that
                # consumed it and a transcription id we no longer hold cannot be
                # asked for later: this call is the only chance either gets.
                if _forget(client, headers, result_url):
                    retention.release(result_url)
                if _forget(client, headers, audio_url):
                    retention.release(audio_url)
    except httpx.HTTPError as e:  # network / non-2xx
        raise TranscriptionError(f"transcription provider error: {describe_cause(e)}") from e


def _speaker_id(raw) -> str:
    """Gladia's per-utterance diarization id, as a stable string.

    Gladia returns ``speaker`` as a 0-based integer (0, 1, 2, …); a missing or
    null value means the utterance wasn't attributed to anyone. The obvious
    ``str(raw or "")`` collapses speaker ``0`` to ``""`` — ``0`` is falsy — so in
    every two-person lesson the FIRST speaker lost their id (rendered with no
    label) while the second became "Person A". Only ``None`` maps to "".
    """
    if raw is None:
        return ""
    return str(raw).strip()


def _parse_gladia(result: dict) -> Transcript:
    tr = result.get("transcription") or {}
    meta = result.get("metadata") or {}
    try:
        duration_s = max(0.0, float(meta.get("audio_duration") or 0.0))
    except (TypeError, ValueError):
        duration_s = 0.0
    segments: list[TranscriptSegment] = []
    langs: set[str] = set()
    for u in tr.get("utterances") or []:
        if not isinstance(u, dict):
            continue
        lang = str(u.get("language") or "")
        if lang:
            langs.add(lang)
        segments.append(TranscriptSegment(
            start_s=round(float(u.get("start", 0.0)), 2),
            end_s=round(float(u.get("end", 0.0)), 2),
            text=str(u.get("text") or "").strip(),
            language=lang,
            speaker=_speaker_id(u.get("speaker")),
        ))
    full = str(tr.get("full_transcript") or "").strip()
    if not full:
        full = " ".join(s.text for s in segments).strip()
    detected = [str(x) for x in (tr.get("languages") or [])] or sorted(langs)
    return Transcript(text=full, segments=segments, languages=detected,
                      provider="gladia@v2", duration_s=duration_s)
