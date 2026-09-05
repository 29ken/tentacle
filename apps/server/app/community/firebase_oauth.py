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

Deleting an account is the other half. Verification needs no credential of our
own, but erasing the Firebase record does — see ``delete_user`` at the bottom:
the admin REST call is signed with a service-account key, and without one the
identity survives an account deletion the app reported as complete.

Configuration (env):
  TENTACLE_FIREBASE_PROJECT_ID  the Firebase project id — the token's audience
                                and the tail of its issuer URL.
                                Empty/unset ⇒ the endpoint reports "not configured".
  TENTACLE_FIREBASE_SERVICE_ACCOUNT       a service-account key (the JSON itself) …
  TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE  … or a path to read it from.
                                Empty/unset ⇒ sign-in still works; only the
                                delete-the-identity half is off (and says so).
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass

from fastapi import HTTPException

log = logging.getLogger("tentacle.firebase")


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


# --- Deleting the identity ------------------------------------------------------
#
# Account deletion has to reach Firebase too: the email address, the password
# credential, the linked Google identity and Firebase's own sign-in metadata all
# live at Google, where no database cascade of ours can touch them. Leaving them
# behind means a child's email survives an erasure the app called complete.
#
# This needs a credential of our own (verification doesn't — it only checks Google's
# public keys), so it is CONFIGURATION, not code, that switches it on: a service
# account with the Firebase Authentication Admin role. No new dependency —
# ``google-auth`` mints the access token and ``httpx`` makes the call, and both are
# already required. Without the key, deletion still erases everything else and logs
# the gap rather than pretending.

# The admin endpoint firebase-admin's deleteUser() calls under the hood.
_ADMIN_HOST = "https://identitytoolkit.googleapis.com"
# What the access token is scoped to. The service account's IAM role is the real
# bound; the scope just narrows the token to the identity APIs.
_ADMIN_SCOPES = (
    "https://www.googleapis.com/auth/identitytoolkit",
    "https://www.googleapis.com/auth/cloud-platform",
)


def _service_account_info() -> dict | None:
    """The service-account key, from the env var that carries the JSON or the one
    that names a file holding it. None when neither is set or it isn't valid JSON."""
    raw = os.environ.get("TENTACLE_FIREBASE_SERVICE_ACCOUNT", "").strip()
    if not raw:
        path = os.environ.get("TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE", "").strip()
        if not path:
            return None
        try:
            with open(path, "r", encoding="utf-8") as fh:
                raw = fh.read()
        except OSError:
            log.warning("TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE is set but unreadable: %s", path)
            return None
    try:
        info = json.loads(raw)
    except ValueError:
        log.warning("TENTACLE_FIREBASE_SERVICE_ACCOUNT is set but isn't valid JSON")
        return None
    return info if isinstance(info, dict) else None


def can_delete_users() -> bool:
    """Whether an erasure could actually reach Firebase right now — a project id and
    a service-account key. False means account deletion leaves the identity behind."""
    return bool(configured_project_id()) and _service_account_info() is not None


def _delete(uid: str, project_id: str, info: dict) -> None:
    """The real admin call. Isolated so tests can monkeypatch this one function and
    exercise the erase path without the network or a service-account key."""
    import httpx
    from google.auth.transport.requests import Request
    from google.oauth2 import service_account

    creds = service_account.Credentials.from_service_account_info(
        info, scopes=list(_ADMIN_SCOPES)
    )
    creds.refresh(Request())
    r = httpx.post(
        f"{_ADMIN_HOST}/v1/projects/{project_id}/accounts:delete",
        json={"localId": uid},
        headers={"Authorization": f"Bearer {creds.token}"},
        timeout=10.0,
    )
    r.raise_for_status()


def delete_user(uid: str) -> bool:
    """Erase the Firebase Authentication record for ``uid`` — the email, the password
    credential and every linked provider identity.

    Best-effort and never raises, exactly like the other side stores in
    ``delete_account``: an outage at Google must not stop a user deleting their
    account. Returns whether the identity is actually gone, and logs loudly when it
    is not — that residue is the difference between an erasure and a claim of one.
    """
    if not uid:
        return False
    project_id = configured_project_id()
    info = _service_account_info()
    if not project_id or info is None:
        log.warning(
            "account erasure left the Firebase identity %s in place: no service-account "
            "key configured (TENTACLE_FIREBASE_SERVICE_ACCOUNT)",
            uid,
        )
        return False
    try:
        _delete(uid, project_id, info)
    except Exception:  # noqa: BLE001 — never block the deletion on Google
        log.exception("failed to delete the Firebase identity %s", uid)
        return False
    return True
