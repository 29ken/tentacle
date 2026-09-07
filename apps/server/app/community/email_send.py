"""Send transactional email — currently just the sign-up verification code.

No third-party dependency: this uses stdlib ``smtplib`` against an SMTP server you
configure via env. If SMTP isn't configured, the code is *logged* instead of sent
so local development still works end-to-end (and the API can echo it — see
``TENTACLE_EMAIL_DEV_ECHO`` in the community API).

Env (all optional; unset host ⇒ "not configured" — nothing is delivered, and the code
itself is logged only when TENTACLE_EMAIL_DEV_ECHO is on):
  TENTACLE_SMTP_HOST      SMTP server host. Set this in production to actually send.
  TENTACLE_SMTP_PORT      Default 587.
  TENTACLE_SMTP_USER      Username (often the full from-address / an API-key user).
  TENTACLE_SMTP_PASSWORD  Password / app-password / API key.
  TENTACLE_SMTP_FROM      From address (defaults to TENTACLE_SMTP_USER, else a
                          no-reply@jointentacle.com placeholder).
  TENTACLE_SMTP_STARTTLS  "1"/"true" (default) — STARTTLS on a plain connection.
  TENTACLE_SMTP_SSL       "1"/"true" — implicit TLS (SMTPS, usually port 465).
"""

from __future__ import annotations

# Seconds to wait on the mail server before giving up (never block a worker forever).
_SMTP_TIMEOUT_S = 10

import logging
import os
import smtplib
import ssl
from email.message import EmailMessage

log = logging.getLogger("tentacle.email")

APP_NAME = "Tentacle"

# How long a verification code is valid — shown in the email copy; the API is the
# authority (community/api.py EMAIL_CODE_TTL_MIN) and enforces the actual expiry.
_CODE_TTL_MINUTES = 15


def _bool_env(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def smtp_configured() -> bool:
    """True when an SMTP host is set — i.e. mail can actually be delivered."""
    return bool(os.environ.get("TENTACLE_SMTP_HOST"))


def _from_address() -> str:
    return (
        os.environ.get("TENTACLE_SMTP_FROM")
        or os.environ.get("TENTACLE_SMTP_USER")
        or "no-reply@jointentacle.com"
    )


def _masked(address: str) -> str:
    """An address a log line can carry: enough to correlate, not enough to reach.

    The three log lines below name a live account's email — a child's, in the school
    pilot — and awslogs ships them to CloudWatch, whose read access is far broader
    than anything else that sees this address. Masking keeps the lines useful for
    "did the mail go out" without turning the log into a mailing list.
    """
    local, _, domain = address.partition("@")
    if not domain:
        return "<address>"
    head = local[:1] or "?"
    return f"{head}{'*' * max(1, len(local) - 1)}@{domain}"


def send_verification_email(to_email: str, code: str) -> bool:
    """Email a sign-up verification code. Returns True if actually dispatched over
    SMTP, False if SMTP isn't configured (the code is logged instead, so local dev
    works). Raises only on an unexpected SMTP failure when a server *was* configured
    — the caller decides whether that should surface to the user."""
    subject = f"Your {APP_NAME} verification code"
    body = (
        f"Welcome to {APP_NAME}!\n\n"
        f"Your verification code is: {code}\n\n"
        f"Enter it in the app to finish creating your account. "
        f"It expires in {_CODE_TTL_MINUTES} minutes.\n\n"
        "If you didn't request this, you can safely ignore this email."
    )

    if not smtp_configured():
        # No mail server wired up. Don't fail the sign-up — the account exists and the
        # user can hit "resend". But log the CODE only when the dev echo is on: the
        # hosted task injects no SMTP config at all (infra/aws/ecs.yaml), and _setup_logging
        # puts the `tentacle` logger at INFO on a stream handler that awslogs ships to
        # CloudWatch — so this line otherwise writes a live verification code next to a
        # child's email address where anyone with log access can take over the account it
        # belongs to. TENTACLE_EMAIL_DEV_ECHO is the same switch that returns `dev_code`
        # in the API response, so local development is unaffected.
        if _bool_env("TENTACLE_EMAIL_DEV_ECHO", False):
            log.info("[email] (SMTP not configured) verification code for %s: %s", _masked(to_email), code)
        else:
            log.warning("[email] SMTP is not configured — verification code for %s NOT sent", _masked(to_email))
        return False

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = _from_address()
    msg["To"] = to_email
    msg.set_content(body)

    host = os.environ["TENTACLE_SMTP_HOST"]
    port = int(os.environ.get("TENTACLE_SMTP_PORT", "587"))
    user = os.environ.get("TENTACLE_SMTP_USER")
    password = os.environ.get("TENTACLE_SMTP_PASSWORD")
    use_ssl = _bool_env("TENTACLE_SMTP_SSL", False)
    use_starttls = _bool_env("TENTACLE_SMTP_STARTTLS", True)

    context = ssl.create_default_context()
    smtp: smtplib.SMTP
    # Always bound the socket: smtplib's default timeout is None (block forever), and this
    # is called synchronously from register / resend-verification — so a hung mail server
    # permanently consumed a threadpool worker.
    smtp = (
        smtplib.SMTP_SSL(host, port, context=context, timeout=_SMTP_TIMEOUT_S)
        if use_ssl
        else smtplib.SMTP(host, port, timeout=_SMTP_TIMEOUT_S)
    )
    try:
        if use_starttls and not use_ssl:
            smtp.starttls(context=context)
        if user and password:
            smtp.login(user, password)
        smtp.send_message(msg)
    finally:
        try:
            smtp.quit()
        except Exception:  # pragma: no cover - best-effort close
            pass
    log.info("[email] sent verification code to %s", _masked(to_email))
    return True
