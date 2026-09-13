"""Upload-guard + error-shape tests for the API edge.

The hardening contract: bodies are size-capped before being read into memory,
hostile MusicXML (entity definitions, zip bombs) never reaches an XML parser,
out-of-range parameters are rejected by validation, and user-input failures
come back as 400s with a usable message — never a 500 echoing internals.
"""

import asyncio
import io
import threading
import time

import pytest

from fastapi import Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.testclient import TestClient

from app import main, ratelimit
from app.bodylimit import BodyLimitMiddleware
from app.library import api as lib_api

ENTITY_XML = b"""<?xml version="1.0"?>
<!DOCTYPE score-partwise [
  <!ENTITY a "boom">
]>
<score-partwise version="3.1"><part-list/></score-partwise>"""


def _client() -> TestClient:
    return TestClient(main.app)


def test_oversized_score_upload_is_rejected_413(monkeypatch):
    monkeypatch.setattr(main, "MAX_SCORE_MB", 1)
    big = b"<score-partwise>" + b" " * (1024 * 1024 + 32)
    with _client() as client:
        resp = client.post("/score/notes", files={"score": ("big.musicxml", io.BytesIO(big))})
    assert resp.status_code == 413
    assert "too large" in resp.json()["detail"]


def test_xml_entity_definitions_are_rejected_400():
    with _client() as client:
        resp = client.post("/score/notes", files={"score": ("evil.musicxml", io.BytesIO(ENTITY_XML))})
    assert resp.status_code == 400
    assert "entity" in resp.json()["detail"].lower()


def test_analyze_rejects_out_of_range_tuning_a():
    with _client() as client:
        resp = client.post(
            "/analyze",
            files={"audio": ("take.wav", io.BytesIO(b"RIFFxxxx"))},
            data={"score_id": "twinkle", "tuning_a": "9999"},
        )
    assert resp.status_code == 422  # FastAPI validation, before any work happens


def test_analyze_garbage_audio_is_a_400_not_a_500():
    with _client() as client:
        resp = client.post(
            "/analyze",
            files={"audio": ("take.wav", io.BytesIO(b"this is not audio at all"))},
            data={"score_id": "twinkle"},
        )
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert "recording" in detail
    # No leaked internals: tracebacks/paths stay in the server log.
    assert "Traceback" not in detail and "/var/" not in detail and ".py" not in detail


def test_corrupt_mxl_zip_is_rejected_400():
    fake_zip = b"PK\x03\x04 not really a zip"
    with _client() as client:
        resp = client.post("/score/notes", files={"score": ("s.mxl", io.BytesIO(fake_zip))})
    assert resp.status_code == 400
    assert "corrupt" in resp.json()["detail"]


def _midi_bytes(notes: int) -> bytes:
    """A real Standard MIDI File with ``notes`` quarter notes on one track."""
    from music21 import note, stream

    s = stream.Stream()
    for _ in range(notes):
        s.append(note.Note("C4", quarterLength=1))
    return s.write("midi").read_bytes()


def test_an_upload_named_mid_is_not_handed_to_the_midi_parser(tmp_path):
    """music21 picks its parser from the file extension, and the uploaded score's
    only extension was the client's own filename. Every pre-parse guard — the
    <note count above all — bounds MusicXML and nothing else: a MIDI body has no
    <note tags and is not a zip, so it passed every check and went straight to a
    parser that builds an unbounded object graph. The parser must be pinned to
    MusicXML and the temp suffix must come from the bytes, not the name."""
    from app import scorefile
    from app.scoring.score_pipeline import parse_score

    midi = _midi_bytes(8)
    assert midi.startswith(b"MThd")
    scorefile.check_score_payload(midi)  # every byte guard is blind to it, as before
    assert scorefile.score_temp_suffix(midi) == ".musicxml"
    # Even a file that DOES sit at a .mid path must not be parsed as MIDI.
    p = tmp_path / "x.mid"
    p.write_bytes(midi)
    with pytest.raises(Exception):
        parse_score(str(p))
    with _client() as client:
        resp = client.post("/score/notes", files={"score": ("x.mid", io.BytesIO(midi))})
    assert resp.status_code == 400
    assert "MusicXML" in resp.json()["detail"]


def test_the_temp_suffix_follows_the_bytes_not_the_name():
    from app import scorefile

    assert scorefile.score_temp_suffix(b"PK\x03\x04...") == ".mxl"
    assert scorefile.score_temp_suffix(b'<?xml version="1.0"?><score-partwise/>') == ".musicxml"
    assert scorefile.score_temp_suffix(b"") == ".musicxml"


def test_a_400_keeps_its_reason_but_not_the_servers_temp_path(monkeypatch, caplog):
    """The upload routes' 400s are deliberately specific so a musician can fix the
    export — but music21/soundfile/ffmpeg name the file they were handed, and that is
    the server's own temp path. The reason stays, the path goes, the whole thing is
    logged."""
    import logging

    from app import scorefile

    def names_the_path(path, *a, **k):
        raise RuntimeError(f"Error opening '{path}': File contains data in an unknown format.")

    # main imports the scoring helpers by name, so the patch has to land on main's
    # binding; list_parts is the first one the route calls.
    monkeypatch.setattr(main, "list_parts", names_the_path)
    with caplog.at_level(logging.INFO, logger="tentacle"), _client() as client:
        resp = client.post(
            "/score/notes", files={"score": ("s.musicxml", io.BytesIO(b"<score-partwise/>"))}
        )
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert "unknown format" in detail  # the reason survives…
    assert "/tmp" not in detail and "/var" not in detail and ".musicxml'" not in detail
    assert "the file" in detail
    # …and the raw message, path and all, went to the log.
    assert any(".musicxml" in r.getMessage() and "unknown format" in r.getMessage() for r in caplog.records)

    # The helper on its own: paths anywhere in the message, quoted or bare, and a cap.
    assert scorefile.public_reason(ValueError("syntax error: line 1, column 0")) == "syntax error: line 1, column 0"
    assert scorefile.public_reason(RuntimeError("rc=1: /var/folders/ab/T/tmpk9.m4a: Invalid data")) == (
        "rc=1: the file: Invalid data"
    )
    capped = scorefile.public_reason(ValueError("x" * 1000))
    assert len(capped) <= 200 and capped.endswith("…")
    assert scorefile.public_reason(ValueError("")) == "ValueError"


def test_analysis_rate_limit_429_after_budget(monkeypatch):
    # Budget of 1: first request is admitted (fails later as a 400 for the missing
    # score — that's fine, it still consumed the slot), second gets a 429.
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 1)
    ratelimit.reset()
    with TestClient(main.app) as client:
        files = {"audio": ("a.wav", io.BytesIO(b"junk"))}
        assert client.post("/analyze", files=files).status_code == 400
        resp = client.post("/analyze", files=files)
        assert resp.status_code == 429
        assert "try again" in resp.json()["detail"].lower()


def test_rate_limit_disabled_at_zero(monkeypatch):
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 0)
    ratelimit.reset()
    with TestClient(main.app) as client:
        files = {"audio": ("a.wav", io.BytesIO(b"junk"))}
        for _ in range(3):
            assert client.post("/analyze", files=files).status_code == 400


def test_interactive_docs_are_off_when_the_deployment_says_so(monkeypatch):
    """/docs, /redoc and /openapi.json publish the whole route map — every path, every
    body field, and every route docstring — to anyone, and /docs runs a floating-range
    swagger-ui bundle from a CDN on the API's own origin. The ECS task sets
    TENTACLE_DISABLE_DOCS; local dev leaves them on."""
    monkeypatch.delenv("TENTACLE_DISABLE_DOCS", raising=False)
    assert main._docs_kwargs() == {}

    for on in ("1", "true", "YES", "on"):
        monkeypatch.setenv("TENTACLE_DISABLE_DOCS", on)
        assert main._docs_kwargs() == {
            "docs_url": None,
            "redoc_url": None,
            "openapi_url": None,
        }, on

    # Unset/blank must not turn them off by accident — dev would lose the explorer.
    monkeypatch.setenv("TENTACLE_DISABLE_DOCS", "")
    assert main._docs_kwargs() == {}
    with TestClient(main.app) as client:
        assert client.get("/openapi.json").status_code == 200  # this process: dev default


def test_rate_limiter_table_stays_bounded(monkeypatch):
    """The shared limiter table must not grow without bound.

    Mirror of test_community.py's test_rate_limiter_table_stays_bounded for the
    community limiter: /analyze, /score/notes and the library reads are
    UNAUTHENTICATED and keyed by client IP, so a spray of distinct sources inside a
    LONG window (nothing expired, so expiry-based reclaim frees nothing) must still
    be capped — otherwise the table grows unbounded AND every request pays an O(n)
    scan under the global lock.
    """
    monkeypatch.setattr(ratelimit, "MAX_KEYS", 50)
    ratelimit.reset()

    for i in range(500):
        ratelimit.record(f"ip:{i}", 3600.0)
    assert len(ratelimit._hits) <= 50, len(ratelimit._hits)


def test_sweep_expires_each_key_against_its_own_window(monkeypatch):
    """A short-window key's sweep must not expire a long-window key that is still live.

    One table holds every budget's counters, and the sweep runs on whichever route
    recorded last. A library request carries the 60 s burst window; the /analyze
    ceiling is 3600 s. Judging every key against the caller's window hands an attacker
    their hourly analysis budget back once a minute — burst 60 analyses, idle a minute
    while spraying the library, and the counter the ceiling lives in is gone.
    """
    monkeypatch.setattr(ratelimit, "MAX_KEYS", 10)
    ratelimit.reset()

    ratelimit.record("analyze:1.2.3.4", 3600.0)
    stale = [f"library-burst:stale{i}" for i in range(5)]
    for key in stale:
        ratelimit.record(key, 60.0)

    # Age those six by 100 s: past the 60 s burst window, nowhere near the hourly one.
    old = time.monotonic() - 100
    for key in ["analyze:1.2.3.4", *stale]:
        ratelimit._hits[key] = [old]

    # Enough fresh burst keys to push the table over MAX_KEYS, so the sweep runs — with
    # the 60 s window, because that is what the library route records with.
    for i in range(6):
        ratelimit.record(f"library-burst:fresh{i}", 60.0)

    assert "analyze:1.2.3.4" in ratelimit._hits, "the hourly counter was swept early"
    assert not [k for k in ratelimit._hits if k in stale], "the burst keys should be gone"


# A minimal well-formed single-note score, enough to reach the parse (so the guard,
# not a validation 400, is what's under test).
_VALID_SCORE = b"""<?xml version="1.0"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
  </measure></part>
</score-partwise>"""


def test_score_notes_upload_is_rate_limited(monkeypatch):
    """/score/notes runs an unauthenticated, CPU-bound music21 parse. It was the one
    such upload route with neither the per-IP rate limit nor the analysis semaphore;
    it now carries the same guards as /analyze. Budget of 1 -> the 2nd upload 429s."""
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 1)
    ratelimit.reset()
    with _client() as client:
        files = {"score": ("s.musicxml", io.BytesIO(_VALID_SCORE))}
        assert client.post("/score/notes", files=files).status_code == 200
        resp = client.post("/score/notes", files={"score": ("s.musicxml", io.BytesIO(_VALID_SCORE))})
        assert resp.status_code == 429
        assert "try again" in resp.json()["detail"].lower()


def test_score_notes_reads_the_upload_after_the_limit_and_off_the_loop(monkeypatch):
    """Order matters as much as the guards themselves.

    Reading the upload means inflating an .mxl in full to scan it for entities, so a
    40 KB body can ask for tens of MB of CPU. Done before the limiter, a flood past
    the budget still costs that per request and merely ends in a 429; done in the
    coroutine body, it burns the event loop and stalls every other route. So: the
    refused request must never reach the reader, and the admitted one must do its
    reading on a heavy-pool worker.
    """
    seen: list[str] = []
    real_read = main._read_upload

    def read_upload(up, max_mb, what):
        seen.append(threading.current_thread().name)
        return real_read(up, max_mb, what)

    monkeypatch.setattr(main, "_read_upload", read_upload)
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 1)
    ratelimit.reset()
    def files():
        return {"score": ("s.musicxml", io.BytesIO(_VALID_SCORE))}

    with _client() as client:
        assert client.post("/score/notes", files=files()).status_code == 200
        assert client.post("/score/notes", files=files()).status_code == 429
    assert len(seen) == 1, "the 429'd upload was read before it was refused"
    assert seen[0].startswith(main._HEAVY_POOL._thread_name_prefix)


def test_library_reads_are_rate_limited(monkeypatch):
    """/library/search, /musicxml and /notes take no auth and do real per-request work
    (an FTS query, an .mxl inflate, a music21 parse). They had no budget at all — one
    address could spend the whole task on them. Budget of 1 -> the 2nd read 429s."""
    monkeypatch.setattr(lib_api, "LIBRARY_BURST_PER_MIN", 1)
    ratelimit.reset()
    with _client() as client:
        assert client.get("/library/search", params={"q": "bach"}).status_code == 200
        resp = client.get("/library/search", params={"q": "bach"})
        assert resp.status_code == 429
        assert "try again" in resp.json()["detail"].lower()
        assert int(resp.headers["retry-after"]) >= 1
        # Every unauthenticated CPU-bound route in the router shares the budget.
        assert client.get("/library/pdmx/x/notes").status_code == 429
        assert client.get("/library/pdmx/x/musicxml").status_code == 429
        # …including the two lookups on unindexed FTS columns, each a scan of the whole
        # catalog per miss, which sat outside it.
        assert client.get("/library/pdmx/x").status_code == 429
        assert client.get("/library/work-movements", params={"work_uid": "x"}).status_code == 429


def test_a_search_page_past_the_ceiling_is_a_422_not_a_500():
    """The page becomes a SQLite OFFSET; past 2**63 the binding itself raised, and an
    unauthenticated request was a 500 with a traceback every time. The community lists
    cap the page; search did not."""
    ratelimit.reset()
    with _client() as client:
        assert client.get("/library/search", params={"q": "b", "page": 10**20}).status_code == 422
        assert client.get("/library/search", params={"q": "b", "page": lib_api.MAX_PAGE}).status_code == 200


def test_library_budget_windows_are_independently_disabled(monkeypatch):
    """0 turns a window off (trusted LAN / load tests) without disabling the other."""
    monkeypatch.setattr(lib_api, "LIBRARY_BURST_PER_MIN", 0)
    monkeypatch.setattr(lib_api, "LIBRARY_MAX_PER_HOUR", 2)
    ratelimit.reset()
    with _client() as client:
        for _ in range(2):
            assert client.get("/library/search", params={"q": "b"}).status_code == 200
        assert client.get("/library/search", params={"q": "b"}).status_code == 429


def test_a_classroom_sized_burst_is_not_throttled():
    """The budget is keyed on IP, and a whole class sits behind ONE school NAT.

    So the number that matters is not "requests a player makes", it's "requests a
    classroom makes". 30 pupils each firing 4 library requests inside the same
    minute — a class told to look up the same piece at once — must all be served.
    A naive 60/hour/IP would have thrown out 25 of those 30 children.
    """
    ratelimit.reset()
    pupils, each = 30, 4
    assert lib_api.LIBRARY_BURST_PER_MIN >= pupils * each
    assert lib_api.LIBRARY_MAX_PER_HOUR >= pupils * each
    with _client() as client:
        codes = {
            client.get("/library/search", params={"q": f"study {n}"}).status_code
            for _ in range(each)
            for n in range(pupils)
        }
    assert codes == {200}


def test_cheap_library_routes_are_not_budgeted():
    """The budget pays for CPU, so it only covers the routes that spend it. The
    single-row lookups a score card makes stay free — otherwise browsing costs a
    classroom twice as much budget as the work it actually causes."""
    ratelimit.reset()
    with _client() as client:
        for _ in range(3):
            client.get("/library/sources")
    assert not [k for k in ratelimit._hits if k.startswith("library-")]


def test_cors_default_is_a_safe_allowlist_not_wildcard(monkeypatch):
    """An unset TENTACLE_CORS_ORIGINS must fail closed to a curated list, never '*'."""
    monkeypatch.delenv("TENTACLE_CORS_ORIGINS", raising=False)
    import importlib

    reloaded = importlib.reload(main)
    try:
        assert "*" not in reloaded._cors_origins
        assert "capacitor://localhost" in reloaded._cors_origins
    finally:
        importlib.reload(main)  # restore module state for other tests


def test_the_analysis_budget_is_spent_before_the_body_is_parsed(monkeypatch):
    """The budget check used to be the first statement of the handler, which reads as
    "first" but is not: FastAPI awaits request.form() — parsing the whole multipart,
    spooling each file part to /tmp past 1 MiB — before it validates anything or calls
    the endpoint. So an over-budget caller still made the task read and write 30 MB per
    request just to be told no.

    A body FastAPI would reject as invalid (no audio part) is the tell: it can only
    answer 422 once it has parsed the form, so a 429 here means nothing downstream ran.
    """
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 1)
    ratelimit.reset()
    with _client() as client:
        assert client.post(
            "/analyze", files={"audio": ("a.wav", io.BytesIO(b"junk"))}
        ).status_code == 400
        resp = client.post("/analyze", data={"score_id": "twinkle"})
    assert resp.status_code == 429, resp.status_code
    assert "try again" in resp.json()["detail"].lower()


def test_the_budget_middleware_never_calls_the_app_once_the_budget_is_gone(monkeypatch):
    """The ASGI half of the same contract, without a router in the way: past the budget
    the middleware answers itself and the downstream app is never entered, so no body is
    read at all — and it answers with the Retry-After the limiter raised, because
    building the 429 here bypasses the handler that would otherwise have copied it on.
    """
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 1)
    ratelimit.reset()
    entered: list[str] = []

    async def app(scope, receive, send):
        entered.append(scope["path"])
        main._spend_analysis_budget(Request(scope))   # as the real handlers do

    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    async def receive():
        return {"type": "http.request", "body": b""}

    # ...and it has to be wired in, immediately outside the body ceiling, or none of
    # this runs before the router reads the body.
    installed = [m.cls for m in main.app.user_middleware]
    assert main.AnalysisBudgetMiddleware in installed
    assert installed.index(main.AnalysisBudgetMiddleware) == installed.index(BodyLimitMiddleware) - 1

    mw = main.AnalysisBudgetMiddleware(app)
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/v1/analyze",
        "headers": [(b"cf-connecting-ip", b"203.0.113.9")],
        "client": ("127.0.0.1", 1234),
    }
    asyncio.run(mw(scope, receive, send))   # reaches the app, which spends the one slot
    asyncio.run(mw(scope, receive, send))   # over budget
    assert entered == ["/v1/analyze"]
    assert sent[0]["status"] == 429
    headers = {k.decode(): v.decode() for k, v in sent[0]["headers"]}
    assert int(headers["retry-after"]) > 0, headers


def test_concurrent_uploads_from_one_address_cannot_all_pass_the_check(monkeypatch):
    """The check runs before the body streams; the record runs in the handler after the
    whole upload has been read. Between the two lies the upload itself — seconds, or as
    long as a slow sender likes — and the recorded hits knew nothing about it: N
    simultaneous POSTs from one address all saw the same pre-record count and were all
    admitted, so the hourly budget bound only sequential traffic. The middleware has to
    count what it has admitted and not yet seen finish.
    """
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 2)
    ratelimit.reset()
    release = asyncio.Event()
    entered: list[str] = []

    async def slow_upload(scope, receive, send):
        # The handler's shape: the whole body first, the record only at the end.
        entered.append(scope["path"])
        await release.wait()
        main._spend_analysis_budget(Request(scope))

    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    async def receive():
        return {"type": "http.request", "body": b""}

    mw = main.AnalysisBudgetMiddleware(slow_upload)
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/v1/analyze",
        "headers": [(b"cf-connecting-ip", b"203.0.113.9")],
        "client": ("127.0.0.1", 1234),
    }

    async def burst():
        # Two admitted and still uploading; the third arrives while nothing has been
        # recorded yet and must be refused on the strength of the two in flight.
        first = asyncio.create_task(mw(scope, receive, send))
        second = asyncio.create_task(mw(scope, receive, send))
        await asyncio.sleep(0)
        assert entered == ["/v1/analyze", "/v1/analyze"]
        # Bounded: an over-admitted third would join the two on the upload and wait.
        third = asyncio.create_task(mw(scope, receive, send))
        done, _ = await asyncio.wait({third}, timeout=1.0)
        assert done, "the third upload was admitted on the strength of nothing recorded"
        statuses = [m["status"] for m in sent if m["type"] == "http.response.start"]
        assert statuses == [429], statuses
        headers = {k.decode(): v.decode() for k, v in sent[0]["headers"]}
        assert int(headers["retry-after"]) > 0, headers
        release.set()
        await asyncio.gather(first, second, third)
        # Both in-flight admissions were released and both slots recorded: still full.
        assert main._inflight == {}
        await mw(scope, receive, send)
        assert [m["status"] for m in sent if m["type"] == "http.response.start"] == [429, 429]

    asyncio.run(burst())


def test_an_admission_that_ends_without_a_record_is_released(monkeypatch):
    """A 413 or a 422 never reaches the handler's record; its in-flight admission must
    not linger either, or a burst of refused uploads would hold slots for ever."""
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 1)
    ratelimit.reset()

    async def refuses(scope, receive, send):
        raise RuntimeError("413 out of the body ceiling")

    async def send(message):
        pass

    async def receive():
        return {"type": "http.request", "body": b""}

    mw = main.AnalysisBudgetMiddleware(refuses)
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/v1/score/notes",
        "headers": [(b"cf-connecting-ip", b"203.0.113.10")],
        "client": ("127.0.0.1", 1234),
    }
    with pytest.raises(RuntimeError):
        asyncio.run(mw(scope, receive, send))
    assert main._inflight == {}
    # …so the next request from that address is admitted (and refused by the app
    # again, not by the budget).
    with pytest.raises(RuntimeError):
        asyncio.run(mw(scope, receive, send))


def test_a_request_that_never_analyses_anything_costs_no_budget(monkeypatch):
    """The check moved out of the handler; the RECORD had to stay in it.

    Spending the slot out here too would charge for every request that never analyses a
    thing — a body FastAPI rejects as invalid, or one the ingress ceiling refuses as too
    large. A whole school shares one address's sixty an hour, so one stale client
    posting the wrong field name would burn the building's allowance on requests that
    read no body and do no work: the opposite of shedding load. Malformed POSTs must
    leave the budget exactly where they found it.
    """
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 2)
    ratelimit.reset()
    with _client() as client:
        for _ in range(3):
            resp = client.post("/analyze", data={"score_id": "twinkle"})  # no audio part
            assert resp.status_code == 422, resp.status_code
        # ...and the budget is still whole: the next real upload is admitted, not 429'd.
        resp = client.post("/analyze", files={"audio": ("a.wav", io.BytesIO(b"junk"))})
    assert resp.status_code == 400, resp.status_code


def test_the_over_budget_429_says_when_to_come_back(monkeypatch):
    """Every other limiter in this tree returns Retry-After and four tests assert it.
    This is the one with an hour-long window — the one where a client most needs to be
    told when to try again — and its 429 is built by hand in the middleware, so it has
    to carry the header across by hand too."""
    monkeypatch.setattr(main, "ANALYZE_MAX_PER_HOUR", 1)
    ratelimit.reset()
    with _client() as client:
        assert client.post(
            "/analyze", files={"audio": ("a.wav", io.BytesIO(b"junk"))}
        ).status_code == 400
        resp = client.post("/analyze", files={"audio": ("a.wav", io.BytesIO(b"junk"))})
    assert resp.status_code == 429
    assert 0 < int(resp.headers["retry-after"]) <= main._RATE_WINDOW_S


def test_responses_are_compressed_at_a_level_the_task_can_afford():
    """Starlette defaults GZipMiddleware to level 9. On the repetitive JSON this
    compresses (a piece\'s /notes timeline) 9 buys a couple of percent of size over 6
    for several times the CPU — and the CPU is half a vCPU shared with the analyses,
    during a burst of thirty pupils opening the same piece at once."""
    gzip_mw = [mw for mw in main.app.user_middleware if mw.cls is GZipMiddleware]
    assert len(gzip_mw) == 1
    assert gzip_mw[0].kwargs["compresslevel"] == main.GZIP_LEVEL
    assert 1 <= main.GZIP_LEVEL <= 6


def test_the_analysis_pool_is_sized_from_the_container_quota_not_the_host(monkeypatch, tmp_path):
    """os.cpu_count() inside a container reports the HOST\'s cores, which is the trap
    the Dockerfile already works around by pinning the BLAS pools by hand. Sized from it
    on a 0.5 vCPU task, the pool admits four analyses onto half a core; each then takes
    long enough to blow ANALYZE_TIMEOUT_S, and a timed-out worker holds its slot until
    it returns, so the queue behind it waits on work nobody wants any more."""
    (tmp_path / "cpu.max").write_text("51200 100000\n")     # cgroup v2: 0.512 cores
    assert main._cgroup_cpus(tmp_path) == 0.512
    (tmp_path / "cpu.max").write_text("max 100000\n")        # no quota -> no answer
    assert main._cgroup_cpus(tmp_path) is None
    assert main._cgroup_cpus(tmp_path / "nothing-here") is None

    monkeypatch.setattr(main, "ANALYZE_WORKERS", 0)
    monkeypatch.setattr(main.os, "cpu_count", lambda: 16)
    monkeypatch.setattr(main, "_cgroup_cpus", lambda *a: 0.5)
    assert main._analysis_workers() == 2
    monkeypatch.setattr(main, "_cgroup_cpus", lambda *a: None)
    assert main._analysis_workers() == 8      # bare metal: fall back to the core count
    monkeypatch.setattr(main, "ANALYZE_WORKERS", 3)
    assert main._analysis_workers() == 3      # ...and the deployment can say outright


def test_health_reports_the_pool_width_the_task_actually_got():
    """Both answers _analysis_workers() can give look identical from outside the
    container, so a deploy onto a runtime that exposes no CPU quota gets a host-sized
    pool and nothing says so. /health reports the resolved width (and the boot log
    prints it beside its inputs) so the deploy after this one can tell which branch
    fired without guessing."""
    with _client() as client:
        body = client.get("/v1/health").json()
    assert body["analysis_workers"] == main.ANALYSIS_POOL_SIZE
    assert body["analysis_workers"] >= 2
