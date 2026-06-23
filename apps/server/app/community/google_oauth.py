"""Verify Google Sign-In ID tokens for ``/community/oauth/google``.

The mobile app obtains a Google ID token (a signed JWT) from the native Google
Sign-In SDK, then POSTs it here. We verify the signature, audience and issuer
against Google's published keys and return only the identity claims we trust.

``google-auth`` (see requirements.txt) is imported *lazily* so the server still
boots and every non-Google feature keeps working even if it isn't installed; a
Google sign-in attempt on such a server returns a clean "not available" error
instead of crashing at startup.

Configuration (env):
  TENTACLE_GOOGLE_CLIENT_IDS  comma-separated OAuth 2.0 client IDs accepted as
                              the token's audience — your iOS client ID, plus the
                              Web client ID if the app also mints server tokens.
                              Empty/unset ⇒ the endpoint reports "not configured".
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from fastapi import HTTPException

# Google stamps one of these as the ``iss`` claim; reject anything else.
_GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}


@dataclass
class GoogleIdentity:
    sub: str  # Google's stable, unique account id — the value we link accounts by
    email: str | None
    email_verified: bool
    name: str | None
    picture: str | None


def configured_client_ids() -> list[str]:
    raw = os.environ.get("TENTACLE_GOOGLE_CLIENT_IDS", "")
    return [c.strip() for c in raw.split(",") if c.strip()]


def is_configured() -> bool:
    return bool(configured_client_ids())


def _verify(id_token: str, client_ids: list[str]) -> GoogleIdentity:
    """Real verification against Google. Isolated so tests can monkeypatch this
    one function and exercise the endpoint without the network or google-auth."""
    try:
        from google.auth.transport import requests as g_requests
        from google.oauth2 import id_token as g_id_token
    except ImportError as exc:  # pragma: no cover - exercised only without the dep
        raise HTTPException(
            status_code=503,
            detail="Google sign-in isn't available on this server (missing google-auth).",
        ) from exc

    # verify_oauth2_token checks the RS256 signature against Google's JWKS and the
    # expiry. It takes a single audience, so try each configured client id until
    # one is accepted (the iOS app and a Web client mint different audiences).
    request = g_requests.Request()
    claims = None
    last_err: Exception | None = None
    for aud in client_ids:
        try:
            claims = g_id_token.verify_oauth2_token(id_token, request, aud)
            break
        except ValueError as e:
            last_err = e
    if claims is None:
        raise HTTPException(
            status_code=401, detail="Google sign-in failed: invalid token."
        ) from last_err

    if claims.get("iss") not in _GOOGLE_ISSUERS:
        raise HTTPException(status_code=401, detail="Google sign-in failed: wrong issuer.")

    return GoogleIdentity(
        sub=str(claims["sub"]),
        email=claims.get("email"),
        email_verified=bool(claims.get("email_verified")),
        name=claims.get("name") or claims.get("given_name"),
        picture=claims.get("picture"),
    )


def verify_google_id_token(id_token: str) -> GoogleIdentity:
    """Verify a Google ID token and return the trusted identity, or raise an
    HTTPException (503 if Google sign-in isn't configured, 401 if the token is
    bad)."""
    client_ids = configured_client_ids()
    if not client_ids:
        raise HTTPException(
            status_code=503, detail="Google sign-in isn't configured on this server."
        )
    return _verify(id_token, client_ids)
