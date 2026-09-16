"""A header the app cannot read is not a signal.

The app is always cross-origin to the API — capacitor://localhost against
api.jointentacle.com, with no native HTTP plugin in between — and a browser hides
every non-safelisted response header from a cross-origin fetch unless the server
names it in Access-Control-Expose-Headers. Every consumer of X-Consent-Required
(the library consent hold, the age-gate prompt, the import hold) keys on that header
alone, so without the expose list they all read null on a device while every
TestClient test, which is not subject to CORS filtering, kept passing.
"""

from __future__ import annotations

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import main

ORIGIN = "capacitor://localhost"


@pytest.fixture()
def held_route():
    """A route that answers the way a consent-gated write does, for one test."""

    @main.app.get("/_test_held")
    def _held():  # pragma: no cover - the raise is the point
        raise HTTPException(
            status_code=403,
            detail="parental consent required",
            headers={"X-Consent-Required": "parental_consent_required", "Retry-After": "60"},
        )

    yield
    main.app.router.routes = [
        r for r in main.app.router.routes if getattr(r, "path", None) != "/_test_held"
    ]


def _exposed(resp) -> set[str]:
    raw = resp.headers.get("access-control-expose-headers") or ""
    return {h.strip().lower() for h in raw.split(",") if h.strip()}


def test_the_consent_signal_is_readable_from_the_app_origin(held_route):
    with TestClient(main.app, raise_server_exceptions=False) as client:
        r = client.get("/_test_held", headers={"Origin": ORIGIN})
    assert r.status_code == 403
    assert r.headers["x-consent-required"] == "parental_consent_required"
    # The server sends the header; this is what lets a cross-origin fetch SEE it.
    assert "x-consent-required" in _exposed(r)
    assert "retry-after" in _exposed(r)


def test_the_deprecation_flag_on_the_bare_mount_is_readable_too():
    with TestClient(main.app) as client:
        r = client.get("/health", headers={"Origin": ORIGIN})
    assert r.status_code == 200
    assert r.headers.get("deprecation") == "true"
    assert "deprecation" in _exposed(r)
