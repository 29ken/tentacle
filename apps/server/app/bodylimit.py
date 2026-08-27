"""Refuse an oversize request body BEFORE anything reads it.

Every upload route caps what it reads (``scorefile.read_upload``, the lesson and
classroom readers) — but those caps run on an ``UploadFile`` that Starlette has
ALREADY spooled to disk in full. Its multipart parser bounds the non-file fields
only; a file part streams into a SpooledTemporaryFile with no cumulative limit, so
an unauthenticated POST to /analyze could write multiple GB to /tmp before the
first size check, rate limit, or auth ran. This is the missing ingress cap.

Pure ASGI, sitting outside the multipart parser: a body whose Content-Length is
over the ceiling is refused without a byte of it being read, and a chunked body
(no Content-Length) is cut off at the ceiling as it streams in. Limits are looked
up per path on each request, so the analysis routes get a ceiling barely above
the two uploads they accept and everything else gets the global one.
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import HTTPException

Scope = dict[str, Any]
Receive = Callable[[], Awaitable[dict[str, Any]]]
Send = Callable[[dict[str, Any]], Awaitable[None]]

MB = 1024 * 1024


class BodyLimitMiddleware:
    """``limit_for(path)`` returns the ceiling in BYTES for a request path. It is called
    per request rather than resolved once so the caps it derives from can be tuned (or
    monkeypatched in a test) without rebuilding the middleware stack."""

    def __init__(self, app: Any, limit_for: Callable[[str], int]) -> None:
        self.app = app
        self.limit_for = limit_for

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self.limit_for(scope.get("path", ""))
        declared = _content_length(scope)
        if declared is not None and declared > limit:
            await _reject(send, limit)
            return

        seen = 0

        async def counted() -> dict[str, Any]:
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    # Raised INTO the app's read (request.form()/body()), where FastAPI's
                    # exception handling turns it into the same 413 the declared path
                    # sends — the multipart parser never sees the rest of the body. This
                    # only works with the middleware INNERMOST: a BaseHTTPMiddleware
                    # between here and the router would catch the raise in an anyio task
                    # group and hand FastAPI an ExceptionGroup instead (see main.py).
                    raise HTTPException(status_code=413, detail=detail_for(limit))
            return message

        await self.app(scope, counted, send)


def detail_for(limit: int) -> str:
    return f"request body too large (max {limit // MB} MB)"


def _content_length(scope: Scope) -> int | None:
    for name, value in scope.get("headers", []):
        if name == b"content-length":
            try:
                return int(value)
            except ValueError:
                return None
    return None


async def _reject(send: Send, limit: int) -> None:
    body = json.dumps({"detail": detail_for(limit)}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": 413,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})
