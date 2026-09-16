"""The ingress body ceiling (app/bodylimit.py).

The per-route caps read an upload Starlette has already spooled to disk in full, so
they never stopped the spool itself. The contract here: a body over the route's
ceiling is refused on its Content-Length before a byte of it is read, a chunked body
is cut off at the ceiling as it streams, and everything under the ceiling reaches
the route exactly as before.
"""

from __future__ import annotations

import asyncio
import io

from fastapi.testclient import TestClient

from app import main
from app.bodylimit import BodyLimitMiddleware

MB = 1024 * 1024


def _client() -> TestClient:
    return TestClient(main.app)


def test_declared_oversize_body_is_refused_before_the_route_reads_anything(monkeypatch):
    monkeypatch.setattr(main, "MAX_AUDIO_MB", 1)
    monkeypatch.setattr(main, "MAX_SCORE_MB", 0)  # /analyze ceiling: 1 + 0 + 1 slack = 2 MB
    reads: list[int] = []
    monkeypatch.setattr(main, "_read_upload", lambda *a, **k: reads.append(1) or b"")
    with _client() as client:
        resp = client.post(
            "/v1/analyze",
            files={"audio": ("take.wav", io.BytesIO(b"\0" * (3 * MB)))},
            data={"score_id": "twinkle"},
        )
    assert resp.status_code == 413
    assert "too large" in resp.json()["detail"]
    assert reads == []  # the route's own reader never ran


def test_chunked_oversize_body_is_cut_off_at_the_ceiling(monkeypatch):
    monkeypatch.setattr(main, "MAX_AUDIO_MB", 0)
    monkeypatch.setattr(main, "MAX_SCORE_MB", 0)  # ceiling: 1 MB of slack only
    boundary = "tentacle-test"

    def chunks():
        yield (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="audio"; filename="take.wav"\r\n'
            "Content-Type: audio/wav\r\n\r\n"
        ).encode()
        for _ in range(3):
            yield b"\0" * MB

    with _client() as client:
        resp = client.post(
            "/v1/analyze",
            content=chunks(),  # no Content-Length: httpx sends it chunked
            headers={"content-type": f"multipart/form-data; boundary={boundary}"},
        )
    assert resp.status_code == 413
    assert "too large" in resp.json()["detail"]


def test_a_body_under_the_ceiling_reaches_the_route_unchanged():
    # The route's own 400 for garbage audio proves the middleware let it through.
    with _client() as client:
        resp = client.post(
            "/analyze",
            files={"audio": ("take.wav", io.BytesIO(b"this is not audio at all"))},
            data={"score_id": "twinkle"},
        )
    assert resp.status_code == 400


def test_analysis_routes_get_a_tight_ceiling_and_the_rest_the_json_default(monkeypatch):
    monkeypatch.setattr(main, "MAX_AUDIO_MB", 30)
    monkeypatch.setattr(main, "MAX_SCORE_MB", 5)
    monkeypatch.setattr(main, "MAX_BODY_MB", 100)
    assert main._body_limit_for("/v1/analyze") == 36 * MB
    assert main._body_limit_for("/analyze") == 36 * MB  # the bare mount too
    assert main._body_limit_for("/v1/score/notes") == 6 * MB
    assert main._body_limit_for("/v1/library/import") == 6 * MB
    # A route nobody has named is a JSON route until proven otherwise.
    assert main._body_limit_for("/v1/no/such/route") == main.JSON_BODY_BYTES


def _body_routes() -> list[tuple[str, str, str]]:
    """Every (method, path, content-type) that accepts a request body, from the
    OpenAPI schema — which carries the full mounted path, prefixes included, and
    knows whether the body is JSON or multipart."""
    out = []
    for path, methods in main.app.openapi()["paths"].items():
        if not path.startswith("/v1/"):
            continue  # the bare mount is the same router again
        for method, op in methods.items():
            body = op.get("requestBody")
            if not body:
                continue
            for content_type in body["content"]:
                out.append((method.upper(), path, content_type))
    return out


def test_no_json_route_rides_the_global_ceiling():
    """FastAPI reads and json.loads the whole body before the model, the auth
    dependency or the login brake run, and json.loads is a 10–20x amplifier — so a
    JSON route on the 100 MB ceiling is a one-request OOM on the 2 GB task, from
    the unauthenticated login route as easily as any other. The JSON routes were
    capped one at a time as each was noticed; this pins the inversion: a large
    ceiling is something an upload route is GIVEN, never something a route falls
    into.
    """
    routes = _body_routes()
    assert len(routes) > 40  # the enumeration found the app, not an empty schema
    json_routes = [(m, p) for m, p, ct in routes if ct == "application/json"]
    upload_routes = [(m, p) for m, p, ct in routes if ct != "application/json"]
    assert json_routes and upload_routes
    for method, path in json_routes:
        limit = main._body_limit_for(path)
        # Nothing JSON comes within an order of magnitude of the global ceiling…
        assert limit <= main.MAX_BODY_MB * MB // 10, (method, path, limit)
        # …and the bare mount is capped identically.
        assert main._body_limit_for(path[3:]) == limit, (method, path)
    # The unauthenticated auth routes in particular sit on the small default.
    for path in ("/v1/community/login", "/v1/community/register", "/v1/community/oauth/google"):
        assert main._body_limit_for(path) == main.JSON_BODY_BYTES, path
    # And every upload route was named: none of them fell to the JSON default, which
    # would refuse every real upload at 256 KB.
    for method, path in upload_routes:
        assert main._body_limit_for(path) > main.JSON_BODY_BYTES, (method, path)


def test_the_upload_routes_clear_their_own_readers():
    """Each upload route's ceiling sits just above what its handler reads, so the
    route's own "too large" message — not the generic ingress one — is what a
    caller at the quota sees."""
    from app.community import classroom
    from app.lessons import api as lessons

    assignment = "/v1/community/classrooms/c1/assignments/a1"
    assert main._body_limit_for(assignment + "/attachment") == classroom.MAX_ATTACHMENT_BYTES + main._SLACK_BYTES
    assert main._body_limit_for(assignment + "/submissions") == classroom.MAX_SUBMISSION_BYTES + main._SLACK_BYTES
    assert main._body_limit_for("/v1/lessons/process") == (lessons.MAX_LESSON_MB + main._BODY_SLACK_MB) * MB
    # The profile edit is the one JSON body legitimately far above the default: the
    # avatar travels as a data URL of up to MAX_AVATAR characters.
    from app.community import _shared

    assert _shared.MAX_AVATAR < main._body_limit_for("/v1/community/me") < main.MAX_BODY_MB * MB


def test_a_login_body_over_the_json_ceiling_is_refused_before_it_is_parsed(monkeypatch):
    """The whole point: the parse never runs. A 2 MB login body used to be read,
    json.loads'd and handed to pydantic before anything could say no."""
    import json

    parsed: list[int] = []
    real_loads = json.loads

    def counting_loads(*a, **k):
        parsed.append(1)
        return real_loads(*a, **k)

    monkeypatch.setattr(json, "loads", counting_loads)
    body = b'{"username":"x","password":"y","z":[' + b"{}," * (300 * 1024) + b"{}]}"
    assert len(body) > main.JSON_BODY_BYTES
    with _client() as client:
        resp = client.post(
            "/v1/community/login", content=body, headers={"content-type": "application/json"}
        )
    assert resp.status_code == 413
    assert parsed == []  # before resp.json(), which is itself a json.loads
    assert "too large" in resp.json()["detail"]


def test_session_ingest_gets_its_own_ceiling_not_the_global_one():
    """A chunked POST /student/sessions used to ride the 100 MB global ceiling: its
    Content-Length guard sees nothing, and the model-level cap runs only after the
    body has been parsed — which is the expensive part. The streaming counter needs
    the route's real cap to cut it off."""
    from app.student.api import MAX_SESSION_BYTES

    limit = main._body_limit_for("/v1/student/sessions")
    assert MAX_SESSION_BYTES < limit < main.MAX_BODY_MB * MB
    assert main._body_limit_for("/student/sessions") == limit   # the bare mount too


def test_the_learning_profile_gets_its_own_ceiling_not_the_global_one():
    """The profile is the one /student write whose row is re-read on every later
    read (store.get_meta is on the model-load path), so an oversized one is paid
    for ever. Its model-level cap runs after the parse, like every other JSON
    route's — the ingress ceiling is what stops the body being materialised."""
    from app.student.api import MAX_PROFILE_BYTES

    limit = main._body_limit_for("/v1/student/learning-profile")
    assert MAX_PROFILE_BYTES < limit < main.MAX_BODY_MB * MB
    assert main._body_limit_for("/student/learning-profile") == limit  # the bare mount too


def test_global_ceiling_clears_the_largest_upload_any_route_reads():
    from app.community import classroom
    from app.lessons import api as lessons

    assert main.MAX_BODY_MB > lessons.MAX_LESSON_MB
    assert main.MAX_BODY_MB * MB > classroom.MAX_ATTACHMENT_BYTES


def test_middleware_never_calls_the_app_for_a_declared_oversize_body():
    calls: list[str] = []

    async def app(scope, receive, send):
        calls.append(scope["path"])

    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    async def receive():
        return {"type": "http.request", "body": b""}

    mw = BodyLimitMiddleware(app, limit_for=lambda _path: 10)
    scope = {"type": "http", "path": "/x", "headers": [(b"content-length", b"11")]}
    asyncio.run(mw(scope, receive, send))
    assert calls == []
    assert sent[0]["type"] == "http.response.start"
    assert sent[0]["status"] == 413


def test_middleware_passes_a_declared_body_at_the_ceiling(monkeypatch):
    calls: list[str] = []

    async def app(scope, receive, send):
        calls.append(scope["path"])

    async def send(message):
        pass

    async def receive():
        return {"type": "http.request", "body": b""}

    mw = BodyLimitMiddleware(app, limit_for=lambda _path: 10)
    scope = {"type": "http", "path": "/x", "headers": [(b"content-length", b"10")]}
    asyncio.run(mw(scope, receive, send))
    assert calls == ["/x"]


def test_analytics_events_body_is_capped_far_below_the_global_ceiling():
    """The analytics ingest is UNAUTHENTICATED, and both of its own guards — the
    100-event batch cap and the per-IP budget — run inside the handler, i.e. after
    FastAPI has already parsed the body into Python objects. So the ingress ceiling
    is what actually bounds the work here, and riding the 100 MB global one let any
    stranger make the task materialise 100 MB of JSON per request."""
    assert main._body_limit_for("/analytics/events") == main.ANALYTICS_BODY_BYTES
    assert main._body_limit_for("/v1/analytics/events") == main.ANALYTICS_BODY_BYTES
    # Comfortably above a real batch, far below the global ceiling.
    assert main.ANALYTICS_BODY_BYTES <= 4 * MB
    assert main.ANALYTICS_BODY_BYTES < main.MAX_BODY_MB * MB

    oversize = b'{"events":[' + b'{"name":"x"},' * 200_000 + b'{"name":"x"}]}'
    assert len(oversize) > main.ANALYTICS_BODY_BYTES
    with _client() as client:
        resp = client.post(
            "/v1/analytics/events",
            content=oversize,
            headers={"Content-Type": "application/json"},
        )
    assert resp.status_code == 413


def test_a_normal_analytics_batch_still_fits_under_the_ceiling():
    # Whatever the ceiling is, a full-size real batch must still get through it.
    import json

    batch = {
        "events": [
            {
                "name": "app_open",
                "session_id": "s" * 64,
                "platform": "ios",
                "app_version": "1.0.0",
            }
            for _ in range(100)
        ]
    }
    body = json.dumps(batch).encode()
    # A deliberately fat one: every string field at its documented maximum.
    assert len(body) < main.ANALYTICS_BODY_BYTES
    # And the ceiling leaves room to spare rather than sitting on the boundary.
    assert len(body) * 4 < main.ANALYTICS_BODY_BYTES


def test_the_student_documents_get_their_own_ceilings_not_the_global_one():
    """Goals, events and notes are the profile's siblings — an open dict or list
    stored whole and, for goals and events, re-read on every model load — and a
    POST adds a row each time. They rode the 100 MB global ceiling."""
    from app.student.api import MAX_DOCUMENT_BYTES

    for route in ("/student/goals", "/student/events", "/student/notes"):
        limit = main._body_limit_for("/v1" + route)
        assert MAX_DOCUMENT_BYTES < limit < main.MAX_BODY_MB * MB, route
        assert main._body_limit_for(route) == limit, route  # the bare mount too


def test_the_json_write_routes_get_their_own_ceilings_not_the_global_one():
    """Three signed-in JSON routes measured the body only AFTER FastAPI had parsed it.

    A handler-level cap is not an ingress cap: FastAPI reads and json-parses the whole
    body before it even solves the auth dependency, so a 100 MB body on any of these
    was buffered and turned into Python objects in full before anything could refuse it
    — and PUT /community/me/state then json.dumps'd the result back out, doubling the
    peak, before its own 6 MB check. On a single 2 GB task a few of those in parallel
    is the whole API.
    """
    from app.community import _shared
    from app.library import marksdb, shelfdb

    for route, cap in (
        ("/community/me/state", _shared.MAX_STATE_BYTES),
        ("/library/marks/doc", marksdb.MAX_MARK_BYTES),
        ("/library/shelf", shelfdb.MAX_SHELF_BYTES),
    ):
        limit = main._body_limit_for("/v1" + route)
        assert cap < limit < main.MAX_BODY_MB * MB, route
        assert main._body_limit_for(route) == limit, route  # the bare mount too


def test_the_json_ceilings_leave_room_for_the_escaping_they_do_not_measure():
    """The handler caps the DECODED document; the ingress sees the wire form.

    All three routes carry a document as a JSON string, and the handler measures
    len(doc.encode()) after json has un-escaped it — while every quote inside that
    document reaches the ingress as \\" and every newline as \\n. A realistic 20k-entry
    shelf document measures 1.13x on the wire, so a FIXED slack stops covering the
    mismatch as soon as the caps are tuned up (they are all env vars), and the ingress
    starts refusing documents the handler would have stored — with the generic "request
    body too large", not the route's own message, which is the one pushShelf reads
    before deciding whether to retry for ever.
    """
    for cap in (2 * MB, 4 * MB, 6_000_000, 32 * MB, 64 * MB):
        assert main._json_route_limit(cap) >= cap * 1.13, cap
    # ...and a route whose own guard is switched off has nothing to derive from.
    assert main._json_route_limit(0) == main.MAX_BODY_MB * MB


def test_an_oversize_state_body_is_refused_at_the_ingress():
    """...and end to end: over the ceiling nothing downstream ever runs — not the JSON
    parser, not even the auth dependency, so the 413 arrives unauthenticated."""
    from app.community import _shared

    # Over what put_state will store (plus the escaping slack the ingress allows for),
    # and nowhere near the global ceiling — so a 413 here can only have come from a
    # ceiling this route was given of its own.
    ceiling = main._body_limit_for("/v1/community/me/state")
    body = b"x" * (ceiling + 1024)
    assert _shared.MAX_STATE_BYTES < ceiling
    assert len(body) * 4 < main.MAX_BODY_MB * MB
    with _client() as client:
        resp = client.put(
            "/v1/community/me/state",
            content=body,
            headers={"Content-Type": "application/json"},
        )
    assert resp.status_code == 413
    assert "too large" in resp.json()["detail"]


def test_the_scan_upload_has_headroom_over_its_own_quota(monkeypatch):
    """The scan PUT is the largest body any route accepts, and it fell through to the
    global ceiling — which is the SAME number, so a scan at exactly the quota had zero
    headroom and the ingress 413 pre-empted the route\'s own message (and its careful
    503-vs-413 story) the moment either constant moved."""
    from app.library import scanstore

    limit = main._body_limit_for("/v1/library/scans/abc123")
    assert limit > scanstore.MAX_SCAN_BYTES
    assert main._body_limit_for("/library/scans/abc123") == limit  # the bare mount too
    # Derived from the quota at request time, so raising the quota carries the headroom
    # with it instead of colliding with the global ceiling again. (Asserting the global
    # ceiling clears the quota would prove nothing now — this route no longer reaches
    # it — and would still accept the exact equality that had no headroom at all.)
    monkeypatch.setattr(scanstore, "MAX_SCAN_BYTES", 300 * MB)
    assert main._body_limit_for("/v1/library/scans/abc123") == 300 * MB + main._SLACK_BYTES
