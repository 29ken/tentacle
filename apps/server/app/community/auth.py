from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)

router = APIRouter()


@router.post("/register")
def register(
    creds: Credentials, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    # When Firebase is the identity provider, the classic password path is CLOSED —
    # otherwise an old-build client could create/use accounts that bypass Firebase
    # (and its email verification). Pre-Firebase accounts migrate by signing in
    # with the same email through /oauth/firebase.
    if firebase_oauth.is_configured():
        raise HTTPException(status_code=403, detail="Sign-in has moved — please update to the latest app.")
    # Throttle account creation per source IP (stops mass-signup / username squatting).
    ip_key = f"register:ip:{_client_ip(request)}"
    _rate_reserve(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)
    username = creds.username.lower().strip()
    if not USERNAME_RE.match(username):
        raise HTTPException(
            status_code=400,
            detail="usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
        )
    # NIST 800-63B-4 memorized-secret policy (length + breach/common blocklist).
    validate_new_password(creds.password, username=username, display_name=creds.display_name)
    email = _normalize_email(creds.email)
    if not _EMAIL_RE.match(email) or len(email) > 254:
        raise HTTPException(status_code=400, detail="enter a valid email address")
    # One verified account per email — a pending (unverified) account doesn't reserve
    # the address (it may never confirm), and claiming it requires inbox access anyway.
    if conn.execute(
        "SELECT 1 FROM users WHERE email = ? AND email_verified = 1", (email,)
    ).fetchone():
        raise HTTPException(status_code=409, detail="an account already uses that email")
    consent_status = _check_age_and_terms(creds)
    role = _normalize_role(creds.role)
    now = cdb.utcnow_iso()
    salt = cdb.new_salt()
    pass_hash = cdb.hash_password(creds.password, salt)
    if creds.display_name:
        content_filter.assert_clean(creds.display_name, field="display name")
    display = (creds.display_name or "").strip() or username
    try:
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, pass_salt, pass_hash, created_at, "
            "birth_year, tos_accepted_at, tos_version, consent_status, role, email_verified) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) RETURNING id",
            (username, display, email, salt, pass_hash, now,
             creds.birth_year, now, TOS_VERSION, consent_status, role),
        )
        user_id = cur.fetchone()["id"]
    except db_pg.IntegrityError:
        # A failed INSERT aborts the transaction in Postgres; roll back before the
        # reclaim SELECT/UPDATE below can run on this same connection.
        conn.rollback()
        # Username taken. If it's an UNVERIFIED password account — an abandoned or
        # mistyped-email sign-up that never confirmed (owns nothing, reserves no
        # email) — let this registration reclaim it in place: overwrite its
        # credentials/email and send a fresh code. This is what makes the "wrong
        # email?" fix-and-resubmit flow work. A verified or Google-linked account is
        # a real owner and is never overwritten (still 409).
        existing = conn.execute(
            "SELECT id, email_verified, google_sub FROM users WHERE username = ?", (username,)
        ).fetchone()
        if existing is None or existing["email_verified"] or existing["google_sub"] is not None:
            raise HTTPException(status_code=409, detail="that username is taken")
        conn.execute(
            "UPDATE users SET display_name = ?, email = ?, pass_salt = ?, pass_hash = ?, "
            "created_at = ?, birth_year = ?, tos_accepted_at = ?, tos_version = ?, "
            "consent_status = ?, role = ? WHERE id = ?",
            (display, email, salt, pass_hash, now, creds.birth_year, now, TOS_VERSION,
             consent_status, role, existing["id"]),
        )
        user_id = existing["id"]
    # No session yet: the account is unverified until the emailed code is entered
    # (POST /verify-email issues the real token). This is the whole point — a code
    # goes to the address and the user has to type it back in.
    code = _issue_email_verification(conn, user_id, email)
    resp: dict = {"email_verification_required": True, "email": email}
    if _dev_echo_enabled():
        resp["dev_code"] = code
    return resp


@router.post("/login")
def login(
    creds: Credentials, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    # Classic password login is CLOSED when Firebase is the identity provider — this
    # is what stops an old account (or old-build client) from bypassing Firebase.
    if firebase_oauth.is_configured():
        raise HTTPException(status_code=403, detail="Sign-in has moved — please update to the latest app.")
    username = creds.username.lower().strip()
    ip = _client_ip(request)
    ip_key = f"login:ip:{ip}"
    user_key = f"login:user:{username}"
    # Brute-force / credential-stuffing brake: block once too many FAILED attempts
    # pile up for this username or this IP within the window. The slot is RESERVED
    # before the password is checked and handed back below when it turns out to be
    # right — checking first and recording only on failure let a burst of concurrent
    # requests all pass the check before any of them recorded, so the cap bought
    # one guess per request instead of eight in total.
    _rate_reserve(ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S)
    _rate_reserve(user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S)
    user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if user is None:
        # Hash a dummy so the no-such-user path costs the SAME as a real check —
        # otherwise response timing leaks which usernames exist.
        ok = cdb.dummy_verify(creds.password)  # always False
    else:
        ok = cdb.verify_password(creds.password, user["pass_salt"], user["pass_hash"])
    if not ok:
        # One message for both cases — don't confirm which usernames exist.
        raise HTTPException(status_code=401, detail="wrong username or password")
    _rate_refund(ip_key)  # a good password isn't a failed attempt — give the slot back
    _rate_clear(user_key)  # ...and it clears this account's failure streak outright
    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


@router.post("/verify-email")
def verify_email(
    body: EmailVerify, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Confirm a just-registered account's email with the emailed code. On success
    the account is marked verified and gets its first real session (same
    ``{token, user}`` shape as login) — register itself hands out no token."""
    ip = _client_ip(request)
    username = body.username.lower().strip()
    # Two brakes: per-IP (a guesser spreading attempts across usernames) AND per-
    # account (a distributed guesser hitting ONE account from many IPs — the DB
    # attempt counter resets on resend, so this in-memory per-user cap is what bounds
    # total guesses against an account regardless of source IP). Mirrors login.
    ip_key = f"verify:ip:{ip}"
    user_key = f"verify:user:{username}"
    # Reserved up front, exactly as login does, so a burst of concurrent guesses
    # can't all clear the cap before any of them is counted; the exits that are NOT
    # a wrong code hand their slot back (_uncharge).
    _rate_reserve(ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S)
    _rate_reserve(user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S)

    # Uniform failure for every "your code is no good" case — the SAME 400 body,
    # each charging both brakes — so this endpoint can't be used to probe whether a
    # username exists or is verified/pending/expired (its own anti-enumeration
    # contract). "too many attempts" (429) is the sole distinct case, and only ever
    # reached after real guessing against a real pending account.
    GENERIC = "that code didn't match — try again, or request a new one"

    def _uncharge() -> None:
        _rate_refund(ip_key)
        _rate_refund(user_key)

    user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if user is None or user["email_verified"]:
        raise HTTPException(status_code=400, detail=GENERIC)

    row = conn.execute(
        "SELECT * FROM email_verifications WHERE user_id = ?", (user["id"],)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=400, detail=GENERIC)
    if row["attempts"] >= EMAIL_CODE_MAX_ATTEMPTS:
        _uncharge()  # the DB counter already stopped this one — don't charge twice
        raise HTTPException(status_code=429, detail="too many attempts — request a new code")
    if cdb.utcnow_iso() > row["expires_at"]:
        conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user["id"],))
        conn.commit()  # get_db only commits on a clean return; persist before raising
        raise HTTPException(status_code=400, detail=GENERIC)
    if not hmac.compare_digest(row["code_hash"], cdb.token_digest(body.code.strip())):
        # Persist the attempt BEFORE raising — get_db commits only on a clean return,
        # so without this the counter would roll back and the cap would never bite.
        conn.execute(
            "UPDATE email_verifications SET attempts = attempts + 1 WHERE user_id = ?",
            (user["id"],),
        )
        conn.commit()
        raise HTTPException(status_code=400, detail=GENERIC)

    # Correct code. Two guards against two pending accounts sharing an email:
    #  1. the common sequential case (the other already verified) — checked here;
    #  2. a concurrent double-verify — the partial unique index on (email) WHERE
    #     email_verified=1 makes the UPDATE fail closed (IntegrityError) instead of
    #     racing. Belt and suspenders, since the index is created best-effort.
    email = row["email"]
    if conn.execute(
        "SELECT 1 FROM users WHERE email = ? AND email_verified = 1 AND id != ?",
        (email, user["id"]),
    ).fetchone():
        conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user["id"],))
        conn.commit()  # persist the cleanup before raising (get_db won't on a raise)
        _uncharge()  # the code was RIGHT — this 409 isn't a guess
        raise HTTPException(status_code=409, detail="an account already uses that email")
    try:
        conn.execute("UPDATE users SET email_verified = 1 WHERE id = ?", (user["id"],))
    except db_pg.IntegrityError:
        conn.rollback()
        _uncharge()
        raise HTTPException(status_code=409, detail="an account already uses that email")
    _uncharge()
    conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user["id"],))
    user = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


@router.post("/resend-verification")
def resend_verification(
    body: ResendVerification, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Re-send the verification code for a pending account. Rate-limited per IP;
    always answers ``{"ok": true}`` (never reveals whether the username exists or
    is already verified) — it only actually re-sends for a real, unverified account."""
    username = body.username.lower().strip()
    ip_key = f"resend:ip:{_client_ip(request)}"
    user_key = f"resend:user:{username}"
    # Per-IP AND per-account caps: each resend mints a fresh code and resets the
    # attempt counter, so the per-account cap is what bounds how many codes can be
    # recycled against one account across many IPs (defeats distributed guessing).
    _rate_reserve(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)
    _rate_reserve(user_key, _REGISTER_MAX, _REGISTER_WINDOW_S)

    user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    resp: dict = {"ok": True}
    if user is not None and not user["email_verified"] and user["email"]:
        code = _issue_email_verification(conn, user["id"], user["email"])
        if _dev_echo_enabled():
            resp["dev_code"] = code
    return resp


@router.post("/oauth/google")
def oauth_google(
    body: GoogleAuth, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Sign in (or sign up) with Google. The app sends a Google ID token; we
    verify it, then find-or-create the matching account and issue a session —
    the same ``{token, user}`` shape as register/login."""
    # A Google sign-in can create an account, so it shares register's per-IP brake
    # — but only creation SPENDS it (see /oauth/firebase).
    ip_key = f"oauth:ip:{_client_ip(request)}"
    _rate_check(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)

    try:
        identity = google_oauth.verify_google_id_token(body.id_token)
    except HTTPException:
        _rate_record(ip_key, _REGISTER_WINDOW_S)  # a token that doesn't verify still costs
        raise
    if not identity.email_verified:
        # An unverified Google email could belong to someone else — don't trust it
        # for account linking or creation.
        _rate_record(ip_key, _REGISTER_WINDOW_S)
        raise HTTPException(status_code=401, detail="Your Google email isn't verified.")
    email = identity.email.lower() if identity.email else None

    # 1) Returning Google user — matched by Google's stable account id.
    user = conn.execute("SELECT * FROM users WHERE google_sub = ?", (identity.sub,)).fetchone()

    # 2) Else link to an existing password account with the same VERIFIED email,
    #    so someone who first joined with a password can continue with Google
    #    instead of spawning a duplicate account.
    #
    #    `email_verified = 1` is the whole security of this step. /register does not
    #    reserve an email for an unverified account (no inbox access is needed to
    #    claim one), so linking to any row with a matching address handed the
    #    victim's Google identity — and their session, classrooms and children's
    #    data — to whoever had typed their address into a sign-up form first. An
    #    unverified row owns nothing; step 3 provisions a fresh account instead, and
    #    the pending row is left to expire on its own (the partial unique index on
    #    email only covers verified rows, so the two can coexist).
    if user is None and email:
        existing = conn.execute(
            "SELECT * FROM users WHERE email = ? AND email_verified = 1 AND google_sub IS NULL",
            (email,),
        ).fetchone()
        if existing is not None:
            conn.execute(
                "UPDATE users SET google_sub = ?, email_verified = 1 WHERE id = ?",
                (identity.sub, existing["id"]),
            )
            conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (existing["id"],))
            user = conn.execute("SELECT * FROM users WHERE id = ?", (existing["id"],)).fetchone()

    # 3) New player — provision an account from the Google profile. Google already
    #    verified the email, so the account starts email-verified (no code needed).
    if user is None:
        # The age gate runs on EVERY account creation (400s if the fields are
        # absent; the client answers with the age screen and retries). New-account
        # branch only — a returning Google user is never re-asked.
        consent_status = _check_age_and_terms(body)
        _rate_record(ip_key, _REGISTER_WINDOW_S)  # a NEW account is what the brake is for
        username = _unique_username(conn, email, identity.name)
        salt = cdb.new_salt()
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, google_sub, pass_salt, pass_hash, "
            "created_at, email_verified, birth_year, tos_accepted_at, tos_version, consent_status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?) RETURNING *",
            (
                username,
                (identity.name or "").strip() or username,
                email,
                identity.sub,
                salt,
                cdb.random_password_hash(),  # no password — Google is the credential
                cdb.utcnow_iso(),
                body.birth_year,
                cdb.utcnow_iso(),
                TOS_VERSION,
                consent_status,
            ),
        )
        user = cur.fetchone()

    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


@router.post("/oauth/firebase")
def oauth_firebase(
    body: FirebaseAuth, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Sign in (or sign up) with Firebase Auth. The app signs in through the
    Firebase client SDK (email/password or a provider), then sends the Firebase
    ID token; we verify it, find-or-create the matching account and issue a
    session — the same ``{token, user}`` shape as register/login. Firebase owns
    the credentials (verification emails, password reset); the Tentacle session
    stays the per-request credential."""
    # Can create an account, so it shares the oauth/register per-IP brake — but
    # only account CREATION spends it. Recording every call made a school's shared
    # egress IP the limit: this is the only sign-in path once Firebase is
    # configured, so a class rotating one set of iPads hit "too many attempts" on
    # the 21st student of the hour, with nothing to tell the teacher why. A
    # returning student's sign-in now costs nothing; a token that fails to verify
    # still costs, so junk can't be hammered for free.
    ip_key = f"oauth:ip:{_client_ip(request)}"
    _rate_check(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)

    try:
        identity = firebase_oauth.verify_firebase_id_token(body.id_token)
    except HTTPException:
        _rate_record(ip_key, _REGISTER_WINDOW_S)
        raise
    if not identity.email_verified:
        # Firebase sets email_verified once the user clicks the emailed link (or
        # signs in via a provider that vouches for the address). Until then the
        # address could belong to someone else — no account linking or creation.
        _rate_record(ip_key, _REGISTER_WINDOW_S)
        raise HTTPException(
            status_code=401,
            detail="verify your email first — tap the link we sent, then try again",
        )
    email = identity.email.lower() if identity.email else None

    # 1) Returning Firebase user — matched by Firebase's stable account id.
    user = conn.execute(
        "SELECT * FROM users WHERE firebase_uid = ?", (identity.uid,)
    ).fetchone()

    # 2) Else link to an existing account with the same VERIFIED email — a
    #    pre-Firebase password or Google account continues instead of duplicating.
    #    Unverified rows are excluded for the reason spelled out in /oauth/google
    #    above: they reserve nothing and prove nothing, so linking to one is a
    #    pre-account takeover of whoever really owns the address.
    if user is None and email:
        existing = conn.execute(
            "SELECT * FROM users WHERE email = ? AND email_verified = 1 AND firebase_uid IS NULL",
            (email,),
        ).fetchone()
        if existing is not None:
            conn.execute(
                "UPDATE users SET firebase_uid = ?, email_verified = 1 WHERE id = ?",
                (identity.uid, existing["id"]),
            )
            conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (existing["id"],))
            user = conn.execute("SELECT * FROM users WHERE id = ?", (existing["id"],)).fetchone()

    # 3) New player — provision an account. A sign-up form sends the chosen handle
    #    plus the age gate + Terms acceptance; a bare provider sign-in sends none
    #    and gets a derived handle (mirrors /oauth/google).
    if user is None:
        if body.username:
            username = body.username.lower().strip()
            if not USERNAME_RE.match(username):
                raise HTTPException(
                    status_code=400,
                    detail="usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
                )
            if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
                raise HTTPException(status_code=409, detail="that username is taken")
        else:
            username = _unique_username(conn, email, identity.name)
        # Creating an account ALWAYS runs the age gate + Terms — no exceptions, and
        # only here in the new-account branch (a returning user is never re-asked).
        # /oauth/firebase is the ONLY live signup path when Firebase is configured
        # (/register is closed), so this gate is load-bearing. 400s if the fields
        # are absent; the client answers with the age screen and retries.
        consent_status = _check_age_and_terms(body)
        _rate_record(ip_key, _REGISTER_WINDOW_S)  # a NEW account is what the brake is for
        tos_at, tos_ver = cdb.utcnow_iso(), TOS_VERSION
        # The name the user TYPED is theirs to choose, so it is filtered like any
        # other profile text; the one the identity provider supplies is not, and a
        # real name that trips the blocklist must not lock anyone out of sign-in.
        if body.display_name:
            content_filter.assert_clean(body.display_name, field="display name")
        display = (body.display_name or identity.name or "").strip() or username
        role = _normalize_role(body.role)
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, firebase_uid, pass_salt, "
            "pass_hash, created_at, email_verified, birth_year, tos_accepted_at, "
            "tos_version, consent_status, role) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?) "
            "RETURNING *",
            (
                username,
                display,
                email,
                identity.uid,
                cdb.new_salt(),
                cdb.random_password_hash(),  # no local password — Firebase is the credential
                cdb.utcnow_iso(),
                body.birth_year,
                tos_at,
                tos_ver,
                consent_status,
                role,
            ),
        )
        user = cur.fetchone()

    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


class LogoutBody(BaseModel):
    """Optional: the APNs/FCM token of the device signing out (see logout)."""

    device_token: str = Field(default="", max_length=512)


@router.post("/logout")
def logout(
    body: LogoutBody | None = None,
    authorization: str | None = Header(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Revoke this session — and silence this device's push in the same breath.

    The device de-registration used to be a separate call the app made AFTER this
    one, which meant it arrived with a token this handler had just deleted: it 401'd,
    the client swallowed it, and `device_tokens.enabled` stayed 1. Every homework,
    comment and announcement push for the account that just signed out kept landing
    on the phone — the next person's phone, on a shared iPad or a resold device.

    Doing it here makes the two atomic and covers the client paths that cannot call
    /push/register at all (an auto sign-out on repeated 401s has no live session
    left). Scoped to the token the caller names and to their own user id, so it can
    only ever silence the device in the caller's hand, never their other ones.
    """
    token = _token_from_header(authorization)
    device = (body.device_token if body else "").strip()
    if token:
        digest = cdb.token_digest(token)
        if device:
            try:
                row = conn.execute(
                    "SELECT user_id FROM sessions WHERE token_hash = ?", (digest,)
                ).fetchone()
                if row is not None:
                    conn.execute(
                        "UPDATE device_tokens SET enabled = 0 WHERE token = ? AND user_id = ?",
                        (device, row["user_id"]),
                    )
            except db_pg.Error:
                # Signing out must never fail. A poisoned transaction would take the
                # session DELETE below down with it, so clear it and carry on.
                conn.rollback()
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (digest,))
    return {"ok": True}


@router.post("/password")
def change_password(
    body: PasswordChange,
    authorization: str | None = Header(default=None),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Change the password, then revoke every OTHER session so a leaked/stolen
    token is booted. The caller's current session stays signed in."""
    if not cdb.verify_password(body.current_password, user["pass_salt"], user["pass_hash"]):
        raise HTTPException(status_code=403, detail="current password is incorrect")
    # The replacement must satisfy the same policy as a fresh registration.
    validate_new_password(
        body.new_password, username=user["username"], display_name=user["display_name"]
    )
    salt = cdb.new_salt()
    conn.execute(
        "UPDATE users SET pass_salt = ?, pass_hash = ? WHERE id = ?",
        (salt, cdb.hash_password(body.new_password, salt), user["id"]),
    )
    current = _token_from_header(authorization)
    keep = cdb.token_digest(current) if current else ""
    conn.execute(
        "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", (user["id"], keep)
    )
    return {"ok": True}


@router.post("/logout-all")
def logout_all(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Sign out everywhere — drop all of this account's sessions (incl. the caller's)."""
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
    return {"ok": True}


@router.delete("/me")
def delete_account(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Permanently delete the signed-in account and everything it owns. One DELETE on
    the users row cascades to sessions, posts, likes, comments, follows, repertoire,
    studio presence/comments and classroom membership (ON DELETE CASCADE, which
    Postgres always enforces). Required for account-based App Store apps
    (Guideline 5.1.1(v)) and for GDPR/CCPA erasure.

    The student model, analytics, lessons and the library's per-user stores live in
    SEPARATE databases with no FK back to users, so the cascade cannot reach any of
    them — they must be erased explicitly here, and so must the scan PDFs in S3, which
    no database cascade can touch at all. Without this, a deletion left behind every
    practice session (each embedding a full /analyze report), skill history, teacher
    note, analytics event, verbatim lesson transcript (a minor's recorded voice in a
    lesson with their teacher), every annotation, the shelf, and the scanned sheet
    music itself — all still keyed to the deleted user's id.

    The account's IDENTITY is further out still: on a Firebase deployment the email
    address, the password credential and the linked Google identity are Google's
    records, not ours, and only an admin call can remove them. That call needs a
    service-account key (see firebase_oauth.delete_user); WITHOUT ONE the identity
    survives this endpoint, which logs the gap rather than reporting a complete
    erasure it did not perform.

    Best-effort per store: a failure to reach one of them must not block deleting the
    account itself. Each store COMMITS its own transaction — these connections are not
    the request's, and db_pg's close() rolls back anything uncommitted, so a delete
    without a commit is silently undone the moment the connection goes back to the pool.
    """
    uid = user["id"]

    try:
        from ..student import store as student_store

        with closing(student_store.connect()) as sconn:
            student_store.delete_user_data(sconn, uid)
            sconn.commit()
    except Exception:  # noqa: BLE001 — never block account deletion on a side store
        log.exception("student-model erase failed for user %s", uid)

    try:
        from ..analytics import db as analytics_db

        with closing(analytics_db.connect()) as aconn:
            aconn.execute("DELETE FROM events WHERE user_id = ?", (uid,))
            aconn.commit()
    except Exception:  # noqa: BLE001
        log.exception("analytics erase failed for user %s", uid)

    try:
        from ..lessons import db as lessons_db

        with closing(lessons_db.connect()) as lconn:
            # `result` holds the whole transcript + summary JSON, so the row IS the
            # lesson. Queued/running jobs go too: the audio is already uploaded.
            lconn.execute("DELETE FROM lesson_jobs WHERE user_id = ?", (uid,))
            lconn.commit()
    except Exception:  # noqa: BLE001
        log.exception("lessons erase failed for user %s", uid)

    _erase_library_data(uid)

    # The identity provider holds the email + credentials; nothing local can reach it.
    if user["firebase_uid"]:
        firebase_oauth.delete_user(user["firebase_uid"])

    conn.execute("DELETE FROM users WHERE id = ?", (uid,))
    return {"deleted": True}


# The library's per-user tables all share one database (TENTACLE_LIBRARY_USER_DB), but
# each is created by whichever module first connects — so a build that has never served
# marks has no `user_marks` table. A missing table must skip, not abort the erase, and on
# Postgres a failed statement poisons the transaction until it is rolled back: hence one
# guarded statement at a time rather than a single multi-table DELETE.
_LIBRARY_USER_TABLES = ("user_marks", "user_shelf", "user_scan_files", "user_scores")


def _erase_library_data(uid: int) -> None:
    """Erase this account's annotations, shelf and uploaded scores — and the scan PDFs
    the index points at, which live in S3 where no cascade can reach them.

    Object storage first, on purpose: the index rows are the only record of which keys
    are this user's, so dropping them first would leave the PDFs in the bucket with
    nothing left that knows they exist — undeletable sheet music, indefinitely."""
    try:
        from ..library import marksdb, scanstore
    except Exception:  # noqa: BLE001 - library half not present in this build
        return

    try:
        with closing(marksdb.connect()) as lconn:
            try:
                keys = [
                    r["storage_key"]
                    for r in lconn.execute(
                        "SELECT storage_key FROM user_scan_files WHERE user_id = ?", (uid,)
                    ).fetchall()
                ]
            except Exception:  # noqa: BLE001 - table absent in this build
                lconn.rollback()
                keys = []
            for key in (keys if scanstore.configured() else []):
                try:
                    scanstore.delete_object(key)
                except Exception:  # noqa: BLE001 - a stuck object must not block the rest
                    log.exception("scan object erase failed for user %s (%s)", uid, key)
            for table in _LIBRARY_USER_TABLES:
                try:
                    lconn.execute(f"DELETE FROM {table} WHERE user_id = ?", (uid,))  # noqa: S608
                    lconn.commit()
                except Exception:  # noqa: BLE001 - absent table / unreachable store
                    lconn.rollback()
    except Exception:  # noqa: BLE001
        log.exception("library erase failed for user %s", uid)


@router.get("/me/export")
def export_my_data(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Export everything this account owns as one JSON bundle (GDPR Art.15/20
    access+portability, CCPA right-to-know). Excludes password material, session
    tokens and other users' data."""
    uid = user["id"]

    def rows(sql: str, *params) -> list[dict]:
        try:
            return [dict(r) for r in conn.execute(sql, params).fetchall()]
        except db_pg.Error:
            conn.rollback()  # clear the aborted tx so later reads still run
            return []  # table not present in this build

    profile = {k: user[k] for k in user.keys() if k not in ("pass_salt", "pass_hash")}
    return {
        "exported_at": cdb.utcnow_iso(),
        "profile": profile,
        "posts": rows("SELECT * FROM posts WHERE user_id = ? ORDER BY id", uid),
        "comments": rows("SELECT * FROM comments WHERE user_id = ? ORDER BY id", uid),
        "likes": rows("SELECT post_id, created_at FROM likes WHERE user_id = ?", uid),
        "following": rows("SELECT followee_id, created_at FROM follows WHERE follower_id = ?", uid),
        "followers": rows("SELECT follower_id, created_at FROM follows WHERE followee_id = ?", uid),
        "repertoire": rows("SELECT * FROM repertoire WHERE user_id = ? ORDER BY id", uid),
        "practice_state": rows("SELECT data, updated_at FROM practice_state WHERE user_id = ?", uid),
        "practice_minutes": rows("SELECT day, minutes, updated_at FROM practice_minutes WHERE user_id = ?", uid),
        "studio_comments": rows("SELECT * FROM studio_comments WHERE user_id = ?", uid),
        "classroom_memberships": rows("SELECT * FROM classroom_members WHERE user_id = ?", uid),
        "blocks": rows("SELECT blocked_id, created_at FROM user_blocks WHERE blocker_id = ?", uid),
        "reports_filed": rows(
            "SELECT target_type, target_id, reason, status, created_at FROM reports WHERE reporter_id = ?", uid
        ),
    }


@router.get("/username-available")
def username_available(
    username: str = Query(default="", max_length=80),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Is this username free to claim? Drives the live check in the sign-up and
    change-username UIs. Username existence is already public (profiles, search),
    so this exposes nothing new. Returns ``available`` plus a human ``reason``."""
    name = username.lower().strip()
    if not USERNAME_RE.match(name):
        return {
            "available": False,
            "reason": "usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
        }
    if viewer_row is not None and viewer_row["username"] == name:
        return {"available": True, "reason": "this is already your username"}
    taken = conn.execute("SELECT 1 FROM users WHERE username = ?", (name,)).fetchone()
    return {"available": taken is None, "reason": None if taken is None else "that username is taken"}


@router.post("/username")
def change_username(
    body: UsernameChange,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Change the signed-in account's username. The UNIQUE constraint on users.username
    is the real arbiter of availability, so a check-then-set race still cannot create a
    duplicate (the UPDATE just fails with 409). Sessions are keyed on user id, not the
    name, so the caller stays signed in."""
    name = body.username.lower().strip()
    if not USERNAME_RE.match(name):
        raise HTTPException(
            status_code=400,
            detail="usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
        )
    if name != user["username"]:
        try:
            conn.execute("UPDATE users SET username = ? WHERE id = ?", (name, user["id"]))
        except db_pg.IntegrityError:
            conn.rollback()
            raise HTTPException(status_code=409, detail="that username is taken")
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _profile(conn, fresh, fresh)
