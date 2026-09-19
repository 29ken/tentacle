"""OS push delivery (Apple Push Notification service).

This is the half of the notification system that reaches a phone whose app is
CLOSED. The in-app inbox (``notifications.py``) is the durable record; this module
is the doorbell, and it is deliberately optional:

* **Self-disabling.** With no APNs credentials in the environment — or without the
  two optional wheels (``cryptography`` for the ES256 token, ``h2`` for APNs'
  HTTP/2) — ``is_configured()`` is False and every send is a no-op. The server runs
  exactly as it does today; the inbox still fills. Same convention as the optional
  pitch detectors and the Google sign-in verifier.
* **Off the critical path.** ``send_to_user`` reads the device tokens on the
  caller's connection (psycopg connections are not thread-safe) and then hands the
  actual HTTP to a worker thread, so a slow or unreachable APNs never stalls a
  follow or an assignment post.

Configuration (all env, none baked in):

===============================  ==============================================
``TENTACLE_APNS_KEY``            the .p8 private key's PEM text …
``TENTACLE_APNS_KEY_FILE``       … or a path to read it from
``TENTACLE_APNS_KEY_ID``         the key's 10-char Key ID (Apple Developer portal)
``TENTACLE_APNS_TEAM_ID``        your 10-char Apple Team ID
``TENTACLE_APNS_TOPIC``          the app's bundle id (the APNs "topic")
``TENTACLE_APNS_ENV``            ``production`` (default) or ``sandbox``
===============================  ==============================================

A development build signed with a development profile registers with APNs
*sandbox*; TestFlight/App Store builds use *production*. The same .p8 key works for
both — only the host differs.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import threading
import time

from . import push_i18n

log = logging.getLogger("tentacle.push")

PRODUCTION_HOST = "https://api.push.apple.com"
SANDBOX_HOST = "https://api.sandbox.push.apple.com"

# Apple rejects a provider token older than 1 hour and throttles regeneration, so
# one token is minted and reused for most of that window.
_TOKEN_TTL_S = 45 * 60

# How many sends may be in flight before new ones are dropped. Push is best-effort;
# a backlog behind an unreachable APNs must not grow without bound.
_MAX_INFLIGHT = 64

# An APNs device token is hex — 32 bytes today, and Apple has reserved the right to
# grow it. The token is interpolated into the request PATH below, so anything else
# would be a caller-chosen URL against Apple's host: register_device refuses one
# that doesn't match, and the send skips any legacy row that predates that check.
TOKEN_RE = re.compile(r"[0-9a-fA-F]{64,200}")

_lock = threading.Lock()
_cached_token: tuple[str, float] | None = None  # (jwt, minted_at)
_inflight = 0


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def _private_key_pem() -> str:
    inline = _env("TENTACLE_APNS_KEY")
    if inline:
        # An env var can't hold real newlines in most deploy tooling, so accept the
        # usual escaped form too.
        return inline.replace("\\n", "\n")
    path = _env("TENTACLE_APNS_KEY_FILE")
    if path:
        try:
            with open(path, "r", encoding="utf-8") as fh:
                return fh.read()
        except OSError:
            log.warning("TENTACLE_APNS_KEY_FILE is set but unreadable: %s", path)
    return ""


def is_configured() -> bool:
    """Whether a push could actually be delivered right now — credentials present
    AND the optional wheels importable. The client asks (via /push/register) so it
    can tell "notifications are off" from "this server can't push yet"."""
    if not (
        _private_key_pem()
        and _env("TENTACLE_APNS_KEY_ID")
        and _env("TENTACLE_APNS_TEAM_ID")
        and _env("TENTACLE_APNS_TOPIC")
    ):
        return False
    try:  # both are optional deps; absent = push simply stays off
        import httpx  # noqa: F401
        from cryptography.hazmat.primitives.serialization import (  # noqa: F401
            load_pem_private_key,
        )
    except Exception:
        return False
    return True


def _host() -> str:
    return SANDBOX_HOST if _env("TENTACLE_APNS_ENV").lower() == "sandbox" else PRODUCTION_HOST


# --- The provider token (a signed JWT, ES256) -----------------------------------


def _b64(raw: bytes) -> str:
    """base64url with the padding stripped — JWT's encoding."""
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _mint_token() -> str:
    """A fresh APNs provider token. ES256 over {header}.{claims}, signed with the
    .p8 key; Apple accepts it for an hour."""
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    from cryptography.hazmat.primitives.hashes import SHA256
    from cryptography.hazmat.primitives.serialization import load_pem_private_key

    key = load_pem_private_key(_private_key_pem().encode("utf-8"), password=None)
    header = {"alg": "ES256", "kid": _env("TENTACLE_APNS_KEY_ID")}
    claims = {"iss": _env("TENTACLE_APNS_TEAM_ID"), "iat": int(time.time())}
    signing_input = f"{_b64(json.dumps(header).encode())}.{_b64(json.dumps(claims).encode())}"
    der = key.sign(signing_input.encode("ascii"), ec.ECDSA(SHA256()))
    # JWS wants the raw r||s pair (32 bytes each for P-256), not the DER envelope
    # `cryptography` produces.
    r, s = decode_dss_signature(der)
    raw = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return f"{signing_input}.{_b64(raw)}"


def _provider_token() -> str:
    global _cached_token
    with _lock:
        if _cached_token is not None and time.time() - _cached_token[1] < _TOKEN_TTL_S:
            return _cached_token[0]
        token = _mint_token()
        _cached_token = (token, time.time())
        return token


def reset_token_cache() -> None:
    """Forget the cached provider token (tests, and credential rotation)."""
    global _cached_token
    with _lock:
        _cached_token = None


# --- Sending --------------------------------------------------------------------


def send_to_user(
    conn,
    user_id: int,
    message: push_i18n.Message,
    *,
    ref: str = "",
    kind: str = "",
) -> None:
    """Push one alert to every enabled device of ``user_id``. Returns immediately.

    The token list and the badge count are read HERE, on the request's own
    connection; only the HTTP is handed to a worker. Never raises.

    ``message`` is a template key plus its fill-ins, not words: the words are
    chosen per device, in the language that device registered with (a phone set
    to Korean and an iPad set to English on the same account each get their own),
    so the devices are grouped by language and one payload built per group.
    """
    if not is_configured():
        return
    try:
        # The send side checks what the register side requires. Registering a token
        # needs the strict consent gate — a device token is a persistent identifier,
        # which COPPA treats as personal information — but a row registered before
        # that gate existed, or by an account whose consent later changed, kept
        # ringing: every class announcement pushed to it. The join makes a stored
        # token worthless the moment the account behind it is not consented.
        rows = conn.execute(
            "SELECT d.token, d.locale FROM device_tokens d JOIN users u ON u.id = d.user_id "
            "WHERE d.user_id = ? AND d.enabled = 1 AND u.consent_status = 'granted'",
            (user_id,),
        ).fetchall()
        if not rows:
            return
        by_locale: dict[str, list[str]] = {}
        for r in rows:
            by_locale.setdefault(push_i18n.normalize_locale(r["locale"]), []).append(r["token"])
        badge_row = conn.execute(
            "SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL",
            (user_id,),
        ).fetchone()
        badge = int(badge_row["c"]) if badge_row is not None else 0
    except Exception:
        log.exception("could not read push targets for user %s", user_id)
        return
    for locale, tokens in by_locale.items():
        title, body = push_i18n.render(message, locale)
        payload = {
            "aps": {
                "alert": {"title": title, "body": body},
                "sound": "default",
                "badge": badge,
            },
            # Read by the app when the user taps the banner, to open the right screen.
            "ref": ref,
            "kind": kind,
        }
        _dispatch(tokens, payload)


def _dispatch(tokens: list[str], payload: dict) -> None:
    global _inflight
    with _lock:
        if _inflight >= _MAX_INFLIGHT:
            log.warning("push backlog full (%d in flight) — dropping %d alert(s)",
                        _inflight, len(tokens))
            return
        _inflight += 1
    threading.Thread(target=_send_batch, args=(tokens, payload), daemon=True).start()


def _send_batch(tokens: list[str], payload: dict) -> None:
    global _inflight
    dead: list[str] = []
    try:
        import httpx

        headers = {
            "authorization": f"bearer {_provider_token()}",
            "apns-topic": _env("TENTACLE_APNS_TOPIC"),
            "apns-push-type": "alert",
            "apns-priority": "10",
        }
        body = json.dumps(payload)
        with httpx.Client(http2=True, base_url=_host(), timeout=10.0) as client:
            for token in tokens:
                if not TOKEN_RE.fullmatch(token):
                    log.warning("skipping a device token that isn't APNs-shaped")
                    continue
                try:
                    res = client.post(f"/3/device/{token}", content=body, headers=headers)
                except Exception:
                    log.warning("push to a device failed to send", exc_info=True)
                    continue
                if res.status_code == 200:
                    continue
                reason = ""
                try:
                    reason = res.json().get("reason", "")
                except Exception:
                    reason = res.text[:200]
                # The device uninstalled the app or the token was never ours; stop
                # spending requests on it. Everything else (throttles, outages) is
                # transient — leave the token alone.
                if res.status_code == 410 or reason in {"BadDeviceToken", "Unregistered"}:
                    dead.append(token)
                else:
                    log.warning("APNs rejected a push: %s %s", res.status_code, reason)
    except Exception:
        log.exception("push batch failed")
    finally:
        with _lock:
            _inflight -= 1
    if dead:
        _forget(dead)


def _forget(tokens: list[str]) -> None:
    """Drop tokens APNs told us are gone. Opens its OWN connection — this runs on a
    worker thread, and the request's connection belongs to another one."""
    try:
        from . import db as cdb

        conn = cdb.connect()
        try:
            placeholders = ",".join("?" for _ in tokens)
            conn.execute(
                f"DELETE FROM device_tokens WHERE token IN ({placeholders})", tuple(tokens)
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        log.exception("could not prune %d dead device token(s)", len(tokens))
