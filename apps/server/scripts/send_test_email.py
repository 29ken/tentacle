"""Validate the sign-up email config — sends a real verification email to you.

Fill the TENTACLE_SMTP_* vars in apps/server/.env (see .env.example), then:

    python scripts/send_test_email.py you@example.com

Exercises the exact production path (app/community/email_send.py), so if this
lands in your inbox, sign-up codes will too. Reads .env itself — no need to
source it first.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SERVER_DIR))


def load_dotenv(path: Path) -> None:
    """Tiny .env loader (KEY=VALUE lines; real env wins over the file)."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip("'\"")
        if key and key not in os.environ:
            os.environ[key] = value


def main() -> int:
    if len(sys.argv) != 2 or "@" not in sys.argv[1]:
        print(__doc__)
        return 2
    to_email = sys.argv[1]

    load_dotenv(SERVER_DIR / ".env")
    logging.basicConfig(level=logging.INFO, format="%(message)s")

    from app.community import email_send

    if not email_send.smtp_configured():
        print(
            "TENTACLE_SMTP_HOST is not set (checked the environment and "
            f"{SERVER_DIR / '.env'}).\n"
            "Fill in the TENTACLE_SMTP_* block from .env.example first."
        )
        return 1

    host = os.environ["TENTACLE_SMTP_HOST"]
    print(f"Sending a test verification email to {to_email} via {host}…")
    try:
        email_send.send_verification_email(to_email, "123456")
    except Exception as exc:  # surface the real SMTP error, don't stack-trace
        print(f"\nFAILED: {type(exc).__name__}: {exc}")
        print(
            "Common causes: wrong password (Gmail needs an APP password, not your "
            "login), wrong port/TLS combo (587 = STARTTLS, 465 = TENTACLE_SMTP_SSL=1), "
            "or the provider hasn't verified your from-address/domain."
        )
        return 1
    print(f"\nOK — sent. Check the {to_email} inbox (and spam folder).")
    print("Sign-up verification codes will now be delivered by this server.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
