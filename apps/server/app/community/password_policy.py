"""Password policy — NIST SP 800-63B-4 "memorized secret" rules.

Applied when a password is **set** (register / change-password), which is exactly
where the standard says the length + blocklist checks belong — never at login,
so an account whose password predates a stricter policy can still sign in.

What Revision 4 (the active standard, published 2025) requires and we enforce:

  * length: a minimum length (default 10). NIST's figure for a single-factor
    secret is 15; we set a lower default to keep first-run signup friction down,
    since the blocklist + trivial-secret + name checks below are the real backstops
    against weak *short* secrets. Env-tunable via ``TENTACLE_PASSWORD_MIN_LENGTH``
    (set it to 15 for the standard's single-factor recommendation).
  * NO composition rules: we impose none (no forced upper/lower/digit/symbol).
    Rev 4 makes that a SHALL NOT, not merely a "should not".
  * blocklist: reject known common / breached / context-specific secrets (SHALL).
    A curated list ships in ``common_passwords.txt``; an operator can layer a
    fuller corpus via ``TENTACLE_PASSWORD_BLOCKLIST`` (a newline-delimited file).
  * all Unicode + spaces accepted; we normalize (NFKC) but never strip the
    interior or truncate — a passphrase's spaces are real characters.

There is deliberately no periodic-rotation logic here: Rev 4 says SHALL NOT force
routine expiry (only on evidence of compromise, handled by /password + logout-all).
"""

from __future__ import annotations

import os
import threading
import unicodedata
from pathlib import Path

from fastapi import HTTPException

# Minimum length. Env-tunable (mirrors the rate-limiter knobs). Default 10 — below
# NIST's 15-char single-factor figure, a deliberate choice to lower signup friction;
# the blocklist + trivial/name checks below carry the weight against weak short
# secrets. Set TENTACLE_PASSWORD_MIN_LENGTH=15 for the standard's recommendation.
MIN_PASSWORD_LENGTH = int(os.environ.get("TENTACLE_PASSWORD_MIN_LENGTH", "10"))
# Ceiling mirrors the pydantic ``max_length`` on the request models; long
# passphrases are welcome, this only stops a hand-rolled multi-megabyte body.
MAX_PASSWORD_LENGTH = 128

_BUNDLED_BLOCKLIST = Path(__file__).resolve().parent / "common_passwords.txt"

# Always blocked regardless of the file list: this app's own vocabulary, which a
# breach corpus won't contain but is an "expected" guess for *this* service.
_APP_TERMS = frozenset({"tentacle", "tentacles", "violin", "password", "practice"})

_blocklist_lock = threading.Lock()
_blocklist_cache: frozenset[str] | None = None


def _env_blocklist_path() -> Path | None:
    raw = os.environ.get("TENTACLE_PASSWORD_BLOCKLIST")
    return Path(raw) if raw else None


def _load_blocklist() -> frozenset[str]:
    words: set[str] = set(_APP_TERMS)
    for path in (_BUNDLED_BLOCKLIST, _env_blocklist_path()):
        if path and path.is_file():
            for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
                w = line.strip().lower()
                if w and not w.startswith("#"):
                    words.add(w)
    return frozenset(words)


def _blocklist() -> frozenset[str]:
    # Cached after first use (register/change are rare, but the corpus may be large).
    global _blocklist_cache
    with _blocklist_lock:
        if _blocklist_cache is None:
            _blocklist_cache = _load_blocklist()
        return _blocklist_cache


def _reset_blocklist_cache() -> None:
    """Test hook: drop the cached blocklist so an env override is re-read."""
    global _blocklist_cache
    with _blocklist_lock:
        _blocklist_cache = None


def _normalize(password: str) -> str:
    # NFKC so visually identical secrets compare equal; interior spaces are kept.
    return unicodedata.normalize("NFKC", password)


def _is_trivial(pw: str) -> bool:
    """Catch long-but-empty-of-entropy secrets a finite word list can't enumerate:
    a single repeated character (``aaaaaaaaaaaaaaa``) or one short unit tiled to
    length (``abcabcabcabcabc``)."""
    if len(set(pw)) <= 1:
        return True
    for unit in (1, 2, 3, 4):
        if len(pw) % unit == 0 and pw == pw[:unit] * (len(pw) // unit):
            return True
    return False


def password_problem(
    password: str,
    *,
    username: str | None = None,
    display_name: str | None = None,
) -> str | None:
    """Return a human-readable reason the password is unacceptable, or ``None`` if
    it passes. Pure (no exceptions) so callers can use it for UI or validation."""
    pw = _normalize(password)
    # Length is counted in Unicode code points — how a user perceives "characters".
    if len(pw) < MIN_PASSWORD_LENGTH:
        return (
            f"Use at least {MIN_PASSWORD_LENGTH} characters — a few random words "
            "(a passphrase) is the easy way to get there."
        )
    if len(pw) > MAX_PASSWORD_LENGTH:
        return f"That password is too long (keep it under {MAX_PASSWORD_LENGTH} characters)."
    lowered = pw.lower()
    # Context-specific guesses count as "expected" under the blocklist clause.
    for ctx in (username, display_name):
        if ctx:
            c = ctx.strip().lower()
            if c and (c == lowered or (len(c) >= 4 and c in lowered)):
                return "Don't build your password out of your name or username."
    if _is_trivial(lowered):
        return "That password is too repetitive — mix in some more variety."
    if lowered in _blocklist():
        return (
            "That password shows up in known breaches or common-password lists — "
            "pick something more unique."
        )
    return None


def validate_new_password(
    password: str,
    *,
    username: str | None = None,
    display_name: str | None = None,
) -> None:
    """Raise ``HTTPException(400)`` with a friendly message if the password fails
    policy. Call this wherever a password is established or changed."""
    problem = password_problem(password, username=username, display_name=display_name)
    if problem:
        raise HTTPException(status_code=400, detail=problem)
