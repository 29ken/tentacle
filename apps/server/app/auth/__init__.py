"""Shared request-authentication dependencies.

The bearer token in ``Authorization: Bearer <token>`` is minted by the community
``register``/``login``/``oauth`` endpoints and stored (hashed) in the ``sessions``
table. These FastAPI dependencies resolve that token back to a user row:

* ``viewer`` — the signed-in user or ``None`` (optional auth, public reads)
* ``current_user`` — the signed-in user or a 401 (required auth)

They live here, not in ``community.api``, so any router can depend on auth without
importing — or being imported by — the 2600-line community router. That's what
lets the community router be split into pieces without a cycle: the router layer
imports ``auth``, never the reverse. ``auth`` touches only the community *db* layer
(``community.db``, a leaf) — sessions/users live there — and opens its own
short-lived connection per lookup, so it needs nothing from the router.
"""

from __future__ import annotations

import sqlite3  # kept only for the nominal Row/Connection type hints below

from fastapi import Header, HTTPException

from ..community import db as cdb


def _token_from_header(authorization: str | None) -> str | None:
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    return token.strip()


def _user_for_token(conn: sqlite3.Connection, token: str | None) -> sqlite3.Row | None:
    if not token:
        return None
    cutoff = cdb.session_cutoff_iso()
    if cutoff is None:
        return conn.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
            (cdb.token_digest(token),),
        ).fetchone()
    # Reject tokens older than the session TTL (created_at is fixed-width ISO UTC,
    # so a lexicographic comparison is a correct chronological test).
    return conn.execute(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token_hash = ? AND s.created_at > ?",
        (cdb.token_digest(token), cutoff),
    ).fetchone()


def _authenticate(authorization: str | None) -> sqlite3.Row | None:
    """Resolve the bearer token to a user with a SHORT-LIVED connection.

    Auth is a single SELECT, but as a ``Depends(get_db)`` dependency FastAPI held
    that connection open for the ENTIRE request — so every authenticated handler
    pinned two pool connections at once (this one for auth + the handler's own data
    conn), and cross-DB routes (``/student/*`` and ``/analytics/*`` use their own
    DSN, so FastAPI's dependency cache can't even collapse the two). At
    TENTACLE_PG_POOL_MAX=6 that halves effective concurrency. Open, look up, close:
    the returned Row is a detached snapshot that outlives its connection.
    """
    token = _token_from_header(authorization)
    if not token:
        return None
    conn = cdb.connect()
    try:
        return _user_for_token(conn, token)
    finally:
        conn.close()  # read-only; db_pg close() rolls back, which is a no-op here


def viewer(authorization: str | None = Header(default=None)) -> sqlite3.Row | None:
    """The signed-in user, or None — for public reads with viewer-relative fields."""
    return _authenticate(authorization)


def current_user(authorization: str | None = Header(default=None)) -> sqlite3.Row:
    user = _authenticate(authorization)
    if user is None:
        raise HTTPException(status_code=401, detail="sign in to do that")
    return user
