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


def test_analysis_routes_get_a_tight_ceiling_and_the_rest_the_global_one(monkeypatch):
    monkeypatch.setattr(main, "MAX_AUDIO_MB", 30)
    monkeypatch.setattr(main, "MAX_SCORE_MB", 5)
    monkeypatch.setattr(main, "MAX_BODY_MB", 100)
    assert main._body_limit_for("/v1/analyze") == 36 * MB
    assert main._body_limit_for("/analyze") == 36 * MB  # the bare mount too
    assert main._body_limit_for("/v1/score/notes") == 6 * MB
    assert main._body_limit_for("/v1/library/import") == 6 * MB
    assert main._body_limit_for("/v1/lessons/upload") == 100 * MB


def test_session_ingest_gets_its_own_ceiling_not_the_global_one():
    """A chunked POST /student/sessions used to ride the 100 MB global ceiling: its
    Content-Length guard sees nothing, and the model-level cap runs only after the
    body has been parsed — which is the expensive part. The streaming counter needs
    the route's real cap to cut it off."""
    from app.student.api import MAX_SESSION_BYTES

    limit = main._body_limit_for("/v1/student/sessions")
    assert MAX_SESSION_BYTES < limit < main.MAX_BODY_MB * MB
    assert main._body_limit_for("/student/sessions") == limit   # the bare mount too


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
