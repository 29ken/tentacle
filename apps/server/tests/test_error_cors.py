"""An unhandled 500 has to reach the app as a 500, not as an outage.

Starlette builds its own 500 in ServerErrorMiddleware, which sits ABOVE every
middleware the app adds — CORS included. Without a handler registered on the app
itself, that response carries no Access-Control-Allow-Origin: the WebView's fetch
rejects with an opaque TypeError rather than a status, and the client's error
handling reads that as "the server is unreachable". One slow request while Aurora
wakes from zero would take the whole app offline.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app import main

ORIGIN = "capacitor://localhost"


@pytest.fixture()
def boom_route():
    """A route that raises, mounted for the duration of one test."""

    @main.app.get("/_test_boom")
    def _boom():  # pragma: no cover - the raise is the point
        raise RuntimeError("psycopg pool timeout on tentacle-db.cluster-xyz:5432")

    yield
    main.app.router.routes = [
        r for r in main.app.router.routes if getattr(r, "path", None) != "/_test_boom"
    ]


def test_an_unhandled_error_is_a_readable_500_with_cors(boom_route):
    # raise_server_exceptions=False so the client returns the response the browser
    # would receive rather than re-raising inside the test.
    with TestClient(main.app, raise_server_exceptions=False) as client:
        r = client.get("/_test_boom", headers={"Origin": ORIGIN})

    assert r.status_code == 500
    # The header the WebView needs in order to see the status at all.
    assert r.headers.get("access-control-allow-origin") == ORIGIN
    # And a body it can parse.
    assert r.json()["detail"]


def test_the_error_body_does_not_name_the_database(boom_route):
    """The likeliest exception here is a pool timeout, whose message carries the
    database host, its private address and its port."""
    with TestClient(main.app, raise_server_exceptions=False) as client:
        r = client.get("/_test_boom", headers={"Origin": ORIGIN})

    body = r.text.lower()
    for leak in ("psycopg", "tentacle-db", "5432", "traceback"):
        assert leak not in body, f"the 500 body leaks {leak!r}"
