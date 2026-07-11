"""Verify Firebase Auth ID tokens for ``/community/oauth/firebase``.

Firebase Authentication is the app's identity provider for email/password (and,
through Firebase, Google) sign-in: the client SDK handles credentials, email
verification and password reset, then hands the app a Firebase ID token (a
signed JWT). The app POSTs it here; we verify the signature, audience and
issuer against Google's published keys and return only the claims we trust.
The endpoint then find-or-creates the account and issues a normal Tentacle
session token — Firebase never becomes the per-request credential.

``google-auth`` (see requirements.txt) already ships the verifier
(``verify_firebase_token`` checks against the securetoken signing keys), so
this needs no firebase-admin dependency. It is imported *lazily* so the server
still boots and every non-Firebase feature keeps working even if it isn't
installed.

Configuration (env):
  TENTACLE_FIREBASE_PROJECT_ID  the Firebase project id — the token's audience
                                and the tail of its issuer URL.
                                Empty/unset ⇒ the endpoint reports "not configured".
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from fastapi import HTTPException


@dataclass
class FirebaseIdentity:
    uid: str  # Firebase's stable, unique account id — the value we link accounts by
    email: str | None
    email_verified: bool
    name: str | None
    picture: str | None
    provider: str  # "password", "google.com", … (the token's sign_in_provider)


def configured_project_id() -> str:
    return os.environ.get("TENTACLE_FIREBASE_PROJECT_ID", "").strip()


def is_configured() -> bool:
    return bool(configured_project_id())


def _verify(id_token: str, project_id: str) -> FirebaseIdentity:
    """Real verification against Google. Isolated so tests can monkeypatch this
    one function and exercise the endpoint without the network or google-auth."""
    try:
        from google.auth.transport import requests as g_requests
        from google.oauth2 import id_token as g_id_token
    except ImportError as exc:  # pragma: no cover - exercised only without the dep
        raise HTTPException(
            status_code=503,
            detail="Firebase sign-in isn't available on this server (missing google-auth).",
        ) from exc

    # verify_firebase_token checks the RS256 signature against the Firebase
    # securetoken JWKS, the expiry, and the audience (= the project id).
    try:
        claims = g_id_token.verify_firebase_token(
            id_token, g_requests.Request(), audience=project_id
        )
    except ValueError as e:
        raise HTTPException(
            status_code=401, detail="Firebase sign-in failed: invalid token."
        ) from e

    # The audience check alone would accept a token minted by any Google service
    # for this project — pin the issuer to Firebase Auth, per the Firebase docs.
    if claims.get("iss") != f"https://securetoken.google.com/{project_id}":
        raise HTTPException(status_code=401, detail="Firebase sign-in failed: wrong issuer.")
    if not claims.get("sub"):
        raise HTTPException(status_code=401, detail="Firebase sign-in failed: invalid token.")

    fb = claims.get("firebase") or {}
    return FirebaseIdentity(
        uid=str(claims["sub"]),
        email=claims.get("email"),
        email_verified=bool(claims.get("email_verified")),
        name=claims.get("name"),
        picture=claims.get("picture"),
        provider=str(fb.get("sign_in_provider") or ""),
    )


def verify_firebase_id_token(id_token: str) -> FirebaseIdentity:
    """Verify a Firebase ID token and return the trusted identity, or raise an
    HTTPException (503 if Firebase sign-in isn't configured, 401 if the token is
    bad)."""
    project_id = configured_project_id()
    if not project_id:
        raise HTTPException(
            status_code=503, detail="Firebase sign-in isn't configured on this server."
        )
    return _verify(id_token, project_id)
