from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)

router = APIRouter()


def _rebind_provider_identity(
    conn: sqlite3.Connection, email: str | None, *, provider: str, provider_id: str
) -> sqlite3.Row | None:
    """A provider sign-in for an email a VERIFIED row already holds under some
    OTHER id of the SAME provider — a Firebase account deleted and re-created, a
    Google account re-issued, a project moved. The link step above each caller
    only adopts a row whose provider column is still empty, so this row is skipped
    there; left alone, the provision step would INSERT a second verified row with
    the same email, which idx_users_verified_email refuses — a 500 on every
    attempt, forever.

    The provider verified the address, and a verified address is what the link
    step already trusts to hand a password account to a Google identity, so the
    same trust re-binds the row to the new id and the person carries on as the
    returning user: same username, same classes, same history. The cost is that
    whoever controls the MAILBOX later can take the account over with a fresh
    provider identity — accepted, with two cheap mitigations that do not change
    the outcome: every existing session is deleted, so the old identity's devices
    are signed out rather than silently sharing the account with the new one, and
    a structured line names the re-bind so support can see it happened when the
    original owner asks why they were signed out.

    Returns the re-bound row, or None when no such row exists.
    """
    if not email:
        return None
    existing = conn.execute(
        "SELECT * FROM users WHERE email = ? AND email_verified = 1", (email,)
    ).fetchone()
    if existing is None:
        return None
    column = {"google": "google_sub", "firebase": "firebase_uid"}[provider]
    conn.execute(f"UPDATE users SET {column} = ? WHERE id = ?", (provider_id, existing["id"]))
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (existing["id"],))
    log.info("auth.rebind user_id=%s provider=%s", existing["id"], provider)
    return conn.execute("SELECT * FROM users WHERE id = ?", (existing["id"],)).fetchone()


def _is_child_signup(creds: Credentials) -> bool:
    """Whether this registration takes the PARENT path: the age gate says under-13
    and a parent's address was given. Judged before anything else about the body,
    because it decides which sign-up this is — and a body that fails the gate
    itself is answered by the gate (400), not by the Firebase closure below."""
    if not creds.parent_email:
        return False
    return _check_age_and_terms(creds) == "pending"


def _provider_signup_consent(body: GoogleAuth | FirebaseAuth) -> str:
    """The age gate for a NEW provider account — which an under-13 cannot be.

    A provider identity IS an email: Google's, or the one Firebase verified. A row
    provisioned from it would carry the child's own address, which the parent
    path exists never to collect — an under-13's row has no email, and the
    parent's address is where the consent code goes (_register_child). So on
    these routes the gate's 'pending' is a refusal, raised before anything is
    recorded or inserted, whose detail sends them back to the sign-up that asks
    for a username, a password and a parent's email. It rides the same header
    the gate's own 400s use, so the client can tell it from any other 400 and
    route on it. Only creation comes through here: a returning child, found by
    their provider id or linked by their verified email in the steps above each
    caller, signs in as before and is never re-asked.
    """
    consent_status = _check_age_and_terms(body)
    if consent_status == "pending":
        raise HTTPException(
            status_code=400,
            detail="under-13s sign up with a username, a password and a parent's email "
            "— go back and choose that",
            headers={"X-Consent-Required": "parent_signup_required"},
        )
    return consent_status


@router.post("/register")
def register(
    creds: Credentials, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    # An under-13 signs up with a USERNAME, a password and a PARENT's email, and
    # never an email of their own. The account is server-native even when Firebase
    # owns every other credential, because Firebase's email/password provider would
    # make the parent's address the child's login — and it allows one account per
    # address, so two children of one parent, or the parent's own account, would
    # collide. The parent's address is only ever the place the consent code goes.
    child = _is_child_signup(creds)
    # When Firebase is the identity provider, the classic password path is CLOSED —
    # otherwise an old-build client could create/use accounts that bypass Firebase
    # (and its email verification). Pre-Firebase accounts migrate by signing in
    # with the same email through /oauth/firebase. The child path above is the ONE
    # shape that stays open: it has no email to verify, so there is nothing for it
    # to bypass.
    if firebase_oauth.is_configured() and not child:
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
    # The handle is public everywhere the display name is — the directory, the
    # boards, every class roster — and it BECOMES the display name when none is
    # sent, so a handle that skipped the filter was the display name filter's
    # bypass: leave the name field empty and the roster shows whatever the regex
    # let through.
    content_filter.assert_clean(username, field="username")
    # NIST 800-63B-4 memorized-secret policy (length + breach/common blocklist).
    validate_new_password(creds.password, username=username, display_name=creds.display_name)
    if child:
        return _register_child(creds, username, conn)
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
            "birth_year, birth_month, tos_accepted_at, tos_version, consent_status, role, "
            "email_verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) RETURNING id",
            (username, display, email, salt, pass_hash, now,
             creds.birth_year, creds.birth_month, now, TOS_VERSION, consent_status, role),
        )
        user_id = cur.fetchone()["id"]
    except db_pg.IntegrityError:
        # A failed INSERT aborts the transaction in Postgres; roll back before the
        # reclaim SELECT/UPDATE below can run on this same connection.
        conn.rollback()
        # Username taken. If it's an UNVERIFIED password account that was never used —
        # an abandoned or mistyped-email sign-up that never confirmed — let this
        # registration reclaim it in place: overwrite its credentials/email and send a
        # fresh code. This is what makes the "wrong email?" fix-and-resubmit flow work.
        # A verified or Google-linked account is a real owner and is never overwritten.
        #
        # "Never used" has to be checked, not assumed. The reclaim was written on the
        # premise that an unverified account owns nothing — but /login below reads no
        # email_verified at all and hands an unverified row a full session, and
        # _require_verified_email guards only the feed, comments and follows. So an
        # unverified account can sign in, create classrooms, take submissions from
        # students and accumulate lesson transcripts. Overwriting its credentials on
        # nothing more than knowing the username is then an unauthenticated takeover:
        # the attacker sets their own password on a live teacher account and inherits
        # every class, grade, recording and transcript on it, and the owner is locked
        # out. A row that has ever signed in has been used by somebody, which is
        # exactly the line the original premise was drawing.
        #
        # "Ever signed in" is read off first_login_at, which /login stamps once and
        # nothing clears — NOT off live rows in `sessions`, because Sign out deletes
        # those. Judged on sessions alone, the teacher above became reclaimable the
        # moment she signed out (or the app signed her out after a run of 401s), and
        # her sign-out was the one thing she did that looked like tidying up. The
        # sessions check stays as a backstop for rows that signed in before the stamp
        # existed and still hold a token.
        existing = conn.execute(
            "SELECT id, email_verified, google_sub, first_login_at, parent_email FROM users "
            "WHERE username = ?",
            (username,),
        ).fetchone()
        if existing is None or existing["email_verified"] or existing["google_sub"] is not None:
            raise HTTPException(status_code=409, detail="that username is taken")
        if existing["first_login_at"] is not None:
            raise HTTPException(status_code=409, detail="that username is taken")
        # A child's account never verifies an email (it has none), so it looks
        # exactly like an abandoned sign-up to the checks above — and it is a live
        # account with a session from the moment it was created.
        if existing["parent_email"] is not None:
            raise HTTPException(status_code=409, detail="that username is taken")
        used = conn.execute(
            "SELECT 1 FROM sessions WHERE user_id = ? LIMIT 1", (existing["id"],)
        ).fetchone()
        if used is not None:
            raise HTTPException(status_code=409, detail="that username is taken")
        conn.execute(
            "UPDATE users SET display_name = ?, email = ?, pass_salt = ?, pass_hash = ?, "
            "created_at = ?, birth_year = ?, birth_month = ?, tos_accepted_at = ?, "
            "tos_version = ?, consent_status = ?, role = ? WHERE id = ?",
            (display, email, salt, pass_hash, now, creds.birth_year, creds.birth_month, now,
             TOS_VERSION, consent_status, role, existing["id"]),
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


def _register_child(creds: Credentials, username: str, conn: sqlite3.Connection) -> dict:
    """The under-13 sign-up: username + password, the PARENT's email, no email of
    the child's own. The row starts 'pending' and stays so until the parent's code
    is entered (parent_consent below). A session is issued at once — unlike the
    verified-email path there is nothing for the child to confirm first, and the
    place the code is typed is their own Settings screen, which needs one. The
    row is stamped first_login_at for the same reason /login stamps it: the
    username reclaim must never see this as an unused sign-up."""
    parent_email = _normalize_email(creds.parent_email)
    if not _EMAIL_RE.match(parent_email) or len(parent_email) > 254:
        raise HTTPException(status_code=400, detail="enter a valid email address for a parent")
    # No uniqueness check on the parent's address, on purpose: two children of one
    # parent, and the parent's own account, all legitimately carry it.
    now = cdb.utcnow_iso()
    salt = cdb.new_salt()
    if creds.display_name:
        content_filter.assert_clean(creds.display_name, field="display name")
    display = (creds.display_name or "").strip() or username
    # Always a student, whatever role the body names. A teacher account is the one
    # the class powers rest on — every classmate's recordings, grades and private
    # feedback, and approving a child into a class, which is the school-consent
    # act itself — and none of that is defensible on an under-13; the moment the
    # parent's code granted consent, the row would be a consented teacher account
    # in every rule that reads one. Ignored rather than refused: the form asks for
    # the role on the same step as the birth date, before either side knows which
    # sign-up this is, so a child may well have tapped it, and refusing the whole
    # sign-up at the last step over that tap would send them back two steps for a
    # choice that cannot mean anything here.
    try:
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, parent_email, pass_salt, "
            "pass_hash, created_at, birth_year, birth_month, tos_accepted_at, tos_version, "
            "consent_status, role, email_verified, first_login_at) "
            "VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'student', 0, ?) RETURNING *",
            (username, display, parent_email, salt, cdb.hash_password(creds.password, salt),
             now, creds.birth_year, creds.birth_month, now, TOS_VERSION, now),
        )
        user = cur.fetchone()
    except db_pg.IntegrityError:
        conn.rollback()
        # No reclaim on this path: the reclaim exists for a mistyped email that
        # never confirmed, and a child's sign-up has no such step.
        raise HTTPException(status_code=409, detail="that username is taken")
    code = _issue_parent_consent(conn, user["id"], parent_email, username)
    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], now),
    )
    resp: dict = {
        "token": token,
        "user": _profile(conn, user, user),
        "parent_consent_required": True,
    }
    if _dev_echo_enabled():
        resp["dev_code"] = code
    return resp


@router.post("/login")
def login(
    creds: Credentials, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    username = creds.username.lower().strip()
    ip = _client_ip(request)
    ip_key = f"login:ip:{ip}"
    # Keyed on the account AND where the attempt came from. Keyed on the account
    # alone, the brake was a weapon: the slot is reserved before the password is
    # checked, so anyone who could read a username off the public directory could
    # spend its eight failures every fifteen minutes and hold the real owner at 429
    # for ever — the owner's own CORRECT password was refused before it was ever
    # evaluated. Per source, a guesser can only lock out themselves.
    user_key = f"login:user:{username}:{ip}"
    # …with an account-wide backstop well above it, so spreading the same attack
    # across many IPs is still bounded. That one can in principle be driven to a
    # lockout, but it costs a genuinely distributed attack rather than one stranger.
    account_key = f"login:account:{username}"
    # Brute-force / credential-stuffing brake: block once too many FAILED attempts
    # pile up for this source, this (account, source) pair, or this account within
    # the window. The slot is RESERVED before the password is checked and handed back
    # below when it turns out to be right — checking first and recording only on
    # failure let a burst of concurrent requests all pass the check before any of
    # them recorded, so the cap bought one guess per request instead of eight in total.
    # All three or none (see _rate_reserve_all): a 429 on one must not leave a hit
    # on the others, or a capped pupil's retries drain the school's shared budget.
    _rate_reserve_all(
        (user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S),
        (account_key, _LOGIN_MAX_FAILS_ACCOUNT, _LOGIN_WINDOW_S),
        (ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S),
    )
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
    _rate_clear(account_key)  # (the same, for the account-wide backstop)
    # Classic password login is CLOSED when Firebase is the identity provider — this
    # is what stops an old account (or old-build client) from bypassing Firebase
    # and its email verification. An under-13's account (parent_email set) never
    # had an email to verify, so it is the one shape that stays open. Judged AFTER
    # the password, and only for its rightful owner: answered before it, the 403
    # would have told a stranger which usernames are children's. (That puts a
    # password-validity oracle behind the brakes for legacy accounts — a 403 to the
    # right password, a 401 to a wrong one — which is the accepted cost of not
    # naming the children's accounts.) The slots are given back first: this is the
    # rightful owner typing the right password, not a guess, and counting it would
    # have an old account's owner, retrying the sign-in the app tells them to
    # update for, refused as a guesser after eight taps.
    if firebase_oauth.is_configured() and user["parent_email"] is None:
        raise HTTPException(status_code=403, detail="Sign-in has moved — please update to the latest app.")
    token = cdb.new_token()
    now = cdb.utcnow_iso()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], now),
    )
    # The once-only "this account has been used" stamp that /register's username
    # reclaim reads. It has to survive Sign out, which is why the session row above
    # is not enough on its own.
    conn.execute(
        "UPDATE users SET first_login_at = COALESCE(first_login_at, ?) WHERE id = ?",
        (now, user["id"]),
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
    # Per (account, source) for the same reason as login: keyed on the account alone,
    # a stranger could burn a pending sign-up's guesses and stop the real person ever
    # entering the code that was mailed to them.
    user_key = f"verify:user:{username}:{ip}"
    account_key = f"verify:account:{username}"
    # Reserved up front, exactly as login does, so a burst of concurrent guesses
    # can't all clear the cap before any of them is counted; the exits that are NOT
    # a wrong code hand their slot back (_uncharge).
    _rate_reserve_all(
        (user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S),
        (account_key, _LOGIN_MAX_FAILS_ACCOUNT, _LOGIN_WINDOW_S),
        (ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S),
    )

    # Uniform failure for every "your code is no good" case — the SAME 400 body,
    # each charging both brakes — so this endpoint can't be used to probe whether a
    # username exists or is verified/pending/expired (its own anti-enumeration
    # contract). "too many attempts" (429) is the sole distinct case, and only ever
    # reached after real guessing against a real pending account.
    GENERIC = "that code didn't match — try again, or request a new one"

    def _uncharge() -> None:
        _rate_refund(ip_key)
        _rate_refund(user_key)
        _rate_refund(account_key)  # every brake this request charged, or it leaks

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
    ip = _client_ip(request)
    ip_key = f"resend:ip:{ip}"
    # Per (account, source), as login and verify-email are, not per account alone.
    # Keyed on the bare username the brake was a weapon: the slot is charged before
    # the account is even looked up, and every hit that landed on a real pending
    # account ROTATED its code — so one stranger from one IP could invalidate the
    # code the owner was typing twenty times an hour, fill their inbox with codes
    # they never asked for, and then hold their own Resend at 429 for the rest of
    # the hour. Per source, a stranger only locks out themselves…
    user_key = f"resend:user:{username}:{ip}"
    # …with an account-wide backstop well above it, which is still what bounds how
    # many codes can be recycled against one account across many IPs: each resend
    # resets the attempt counter, so 60 resends × 8 guesses is 480 tries an hour
    # against a million codes.
    account_key = f"resend:account:{username}"
    _rate_reserve_all(
        (user_key, _REGISTER_MAX, _REGISTER_WINDOW_S),
        (account_key, _RESEND_MAX_ACCOUNT, _REGISTER_WINDOW_S),
        (ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S),
    )

    user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    resp: dict = {"ok": True}
    if user is not None and not user["email_verified"] and user["email"]:
        code = _issue_email_verification(conn, user["id"], user["email"])
        if _dev_echo_enabled():
            resp["dev_code"] = code
    else:
        # No code went out, so nothing was recycled against the account: the
        # account-wide slot goes back. The per-source ones stay, because a probe
        # that finds nothing is still a probe.
        _rate_refund(account_key)
    return resp


@router.post("/consent/parent/request")
def request_parent_consent(
    body: ParentConsentRequest,
    request: Request,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Send (or re-send) the parent's consent code for the signed-in child's account.

    Signed in as the child, not username + address in the clear: the screen this
    serves is the child's own Settings, which has a session, and a route that took
    a bare username would be one more place to probe which accounts exist and
    which are children's. With no address on file — an under-13 who came in
    through a provider sign-up before the parent path existed — the body has to
    carry one; with one on file the body may omit it (a plain resend) or replace
    it (the typo the child only notices when nothing arrives).

    Braked exactly as resend-verification is: per (account, source), so a stranger
    can only lock out themselves, with an account-wide backstop that bounds how
    many codes can be recycled against one child across many sources.
    """
    if user["consent_status"] != "pending":
        raise HTTPException(status_code=409, detail="this account doesn't need a parent's OK")
    ip = _client_ip(request)
    _rate_reserve_all(
        (f"parent:user:{user['id']}:{ip}", _REGISTER_MAX, _REGISTER_WINDOW_S),
        (f"parent:account:{user['id']}", _RESEND_MAX_ACCOUNT, _REGISTER_WINDOW_S),
        (f"parent:ip:{ip}", _REGISTER_MAX, _REGISTER_WINDOW_S),
    )
    parent_email = user["parent_email"]
    if body.parent_email:
        candidate = _normalize_email(body.parent_email)
        if not _EMAIL_RE.match(candidate) or len(candidate) > 254:
            raise HTTPException(status_code=400, detail="enter a valid email address for a parent")
        parent_email = candidate
        conn.execute("UPDATE users SET parent_email = ? WHERE id = ?", (parent_email, user["id"]))
    if not parent_email:
        raise HTTPException(status_code=400, detail="enter a parent's email address")
    code = _issue_parent_consent(conn, user["id"], parent_email, user["username"])
    resp: dict = {"ok": True, "parent_email": email_send.masked(parent_email)}
    if _dev_echo_enabled():
        resp["dev_code"] = code
    return resp


@router.post("/consent/parent")
def parent_consent(
    body: ParentConsentCode,
    request: Request,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Grant parental consent for the signed-in child's account with the code the
    parent was emailed. Same shape of defence as verify-email: the slot is reserved
    before the code is checked, the DB attempt counter is persisted before the 400
    is raised so it survives the rollback, and every wrong-code case answers alike.
    The one thing a right code does is flip consent_status; it issues nothing."""
    ip = _client_ip(request)
    user_key = f"parent-code:user:{user['id']}:{ip}"
    account_key = f"parent-code:account:{user['id']}"
    ip_key = f"parent-code:ip:{ip}"
    _rate_reserve_all(
        (user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S),
        (account_key, _LOGIN_MAX_FAILS_ACCOUNT, _LOGIN_WINDOW_S),
        (ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S),
    )
    GENERIC = "that code didn't match — try again, or ask for a new one"

    def _uncharge() -> None:
        _rate_refund(ip_key)
        _rate_refund(user_key)
        _rate_refund(account_key)

    if user["consent_status"] != "pending":
        _uncharge()
        return {"consent_status": user["consent_status"], "changed": False}
    row = conn.execute(
        "SELECT * FROM parent_consents WHERE user_id = ?", (user["id"],)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=400, detail=GENERIC)
    if row["attempts"] >= EMAIL_CODE_MAX_ATTEMPTS:
        _uncharge()
        raise HTTPException(status_code=429, detail="too many attempts — ask for a new code")
    if cdb.utcnow_iso() > row["expires_at"]:
        conn.execute("DELETE FROM parent_consents WHERE user_id = ?", (user["id"],))
        conn.commit()
        raise HTTPException(status_code=400, detail=GENERIC)
    if not hmac.compare_digest(row["code_hash"], cdb.token_digest(body.code.strip())):
        conn.execute(
            "UPDATE parent_consents SET attempts = attempts + 1 WHERE user_id = ?",
            (user["id"],),
        )
        conn.commit()
        raise HTTPException(status_code=400, detail=GENERIC)
    _uncharge()
    now = cdb.utcnow_iso()
    conn.execute(
        "UPDATE users SET consent_status = 'granted', parent_consented_at = ? WHERE id = ?",
        (now, user["id"]),
    )
    conn.execute("DELETE FROM parent_consents WHERE user_id = ?", (user["id"],))
    log.info("consent.parent user_id=%s", user["id"])
    return {"consent_status": "granted", "changed": True}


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

    # 3) A verified row already holds the email under ANOTHER Google id (the
    #    account was re-issued upstream): re-bind it and carry on as that user —
    #    see _rebind_provider_identity for why, and what it costs.
    if user is None:
        user = _rebind_provider_identity(conn, email, provider="google", provider_id=identity.sub)

    # 4) New player — provision an account from the Google profile. Google already
    #    verified the email, so the account starts email-verified (no code needed).
    if user is None:
        # The age gate runs on EVERY account creation (400s if the fields are
        # absent; the client answers with the age screen and retries). New-account
        # branch only — a returning Google user is never re-asked. An under-13 is
        # refused here outright: see _provider_signup_consent.
        consent_status = _provider_signup_consent(body)
        _rate_record(ip_key, _REGISTER_WINDOW_S)  # a NEW account is what the brake is for
        username = _unique_username(conn, email, identity.name)
        salt = cdb.new_salt()
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, google_sub, pass_salt, pass_hash, "
            "created_at, email_verified, birth_year, birth_month, tos_accepted_at, tos_version, "
            "consent_status) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?) RETURNING *",
            (
                username,
                (identity.name or "").strip() or username,
                email,
                identity.sub,
                salt,
                cdb.random_password_hash(),  # no password — Google is the credential
                cdb.utcnow_iso(),
                body.birth_year,
                body.birth_month,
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

    # 3) A verified row already bound to a DIFFERENT firebase_uid (the account
    #    was deleted and re-created upstream): re-bind it and carry on as that
    #    user — see _rebind_provider_identity for why, and what it costs.
    if user is None:
        user = _rebind_provider_identity(conn, email, provider="firebase", provider_id=identity.uid)

    # 4) New player — provision an account. A sign-up form sends the chosen handle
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
            content_filter.assert_clean(username, field="username")  # as /register does
            if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
                raise HTTPException(status_code=409, detail="that username is taken")
        else:
            username = _unique_username(conn, email, identity.name)
        # Creating an account ALWAYS runs the age gate + Terms — no exceptions, and
        # only here in the new-account branch (a returning user is never re-asked).
        # /oauth/firebase is the ONLY live signup path when Firebase is configured
        # (/register is closed), so this gate is load-bearing. 400s if the fields
        # are absent; the client answers with the age screen and retries. An
        # under-13 is refused here outright: see _provider_signup_consent.
        consent_status = _provider_signup_consent(body)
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
            "pass_hash, created_at, email_verified, birth_year, birth_month, tos_accepted_at, "
            "tos_version, consent_status, role) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?) "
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
                body.birth_month,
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

    ONE thing does block it: owning a class. See below.
    """
    uid = user["id"]

    # A class is not a possession of the teacher who made it — it holds other people's
    # work. classrooms.owner_id cascades, so deleting this account would take the class
    # with it: the roster, every assignment, and every student's runs, override grades,
    # teacher feedback and turned-in recordings. Those students never agreed to that and
    # cannot get any of it back, and the confirm dialog they never saw named only
    # "account, posts, comments, follows and practice history".
    #
    # So the erasure is refused while a class is still owned, and the teacher is told
    # exactly which ones and what to do: hand the class to a co-teacher (the People
    # tab's "Transfer ownership", classroom.transfer_ownership), or delete it
    # deliberately (delete_classroom is the endpoint that exists for that and says what
    # it destroys). This delays an erasure request rather than denying it — the account
    # is deletable the moment the classes are — which is the trade chosen over letting
    # one tap end thirty students' records.
    owned = conn.execute(
        "SELECT name FROM classrooms WHERE owner_id = ? ORDER BY id", (uid,)
    ).fetchall()
    if owned:
        names = ", ".join(f"\u201c{r['name']}\u201d" for r in owned)
        raise HTTPException(
            status_code=409,
            detail=(
                f"You still own {names}. Deleting your account would delete the class "
                "as well — every assignment in it and every student's grades, feedback "
                "and turned-in recordings. Hand each class to a co-teacher first "
                "(People tab → Transfer ownership), or delete it yourself if that is "
                "what you want."
            ),
        )

    # Every session ends FIRST, and is committed before any store is touched. The
    # users row — whose cascade is what finally kills the sessions — is deleted last
    # and committed after this handler returns, so for the whole multi-store erase
    # (S3 deletes, the identity-provider call) the bearer token still resolved. The
    # app's analytics flush has a timer and fires on its own; a batch landing after
    # the analytics erase below was stored attributed to this id, which nothing
    # ever erased again. With the sessions gone the same batch lands anonymous.
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
    conn.commit()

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
            # Rows AND the funnel read-model: event_firsts is a snapshot nothing in
            # production refreshes, so a bare DELETE left the account's first-seen
            # timestamps in it under its id. erase_user is the analytics store's own
            # erase and arrives with that section; this call site lands with this one,
            # and an image built from a main that has only one of them must still
            # erase — the except below would otherwise turn the AttributeError into a
            # logged no-op that deletes nothing. Drop the branch once both are on main.
            erase = getattr(analytics_db, "erase_user", None)
            if erase is not None:
                erase(aconn, uid)
            else:
                aconn.execute("DELETE FROM events WHERE user_id = ?", (uid,))
                aconn.commit()
                analytics_db.refresh_event_firsts(aconn)
                # On a database without the refresh index the store's refresh falls
                # back to a plain REFRESH inside this connection's open transaction,
                # and the store that lacks erase_user is the one whose fallback does
                # not commit it — while closing() below rolls back whatever is left
                # open. Commit here so the recompute survives on that image too; on
                # the concurrent path nothing is open and this is a no-op.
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


# --- Data export ----------------------------------------------------------------
#
# The rule this export follows is the ERASE/EXPORT symmetry with delete_account
# above: anything the product destroys as "your data" has to come back out of here
# as "your data", or it is claiming ownership on the way in that it denies on the
# way out. Three deliberate departures from a literal "everything the cascade
# reaches", each of which makes the bundle SMALLER than the erase:
#
#   * CREDENTIALS are never exported — the password salt/hash, session token
#     hashes, the emailed verification code, the APNs device tokens. Handing those
#     back hands over the account (and, for a device token, the ability to push to
#     a child's phone). Sessions and devices are still LISTED, by their timestamps,
#     because "where am I signed in" is the useful half and carries no secret.
#   * OTHER PEOPLE'S WORDS are not this account's to take away: comments other
#     members left on its posts, other members' classroom posts, the reports and
#     blocks filed ABOUT it. All of that is readable in the app; none of it was
#     written by the requester, and Art.20 portability covers what the subject
#     provided. The ONE place someone else's text is exported is the private
#     feedback thread on this student's own work — assignment_comments and
#     assignment_runs.override_note — which is addressed to them, which they
#     already read in the app, and without which a copy of a student's data would
#     be missing every word their teacher said about their playing.
#   * DOCUMENTS AND BLOBS are listed, not inlined. At the quotas in library/*.py
#     and student/api.py one account can hold 100 MB of annotations, 50 MB of
#     imported MusicXML, a bucket of scan PDFs, a recording per submission and
#     20,000 practice sessions of up to 6 MB each — an inline copy would be
#     gigabytes of base64 in one response. Each is exported as its metadata plus
#     the authenticated path that serves it; the same bearer token fetches them.
#
# The side stores (student model, analytics, lessons, library) have no FK back to
# `users`, so they are read on their own connections — best-effort per store, for
# the same reason the erase is: one unreachable database must not cost someone
# their whole export.
#
# Every collection is capped. The bundle is built in memory and serialized as one
# response, and an account's analytics log and skill history are unbounded in a way
# posts and classrooms are not; whatever is cut is named in `truncated`.
_EXPORT_ROW_CAP = 5_000

_EXPORT_NOTES = {
    "blobs": (
        "Recordings, scan PDFs, imported MusicXML, annotation documents and practice-"
        "session payloads are listed with their size and a `download` path rather than "
        "inlined. Fetch each with the same bearer token that fetched this export."
    ),
    "omitted": (
        "Password material, session tokens, the email verification code and device push "
        "tokens are credentials and are never exported. Text other people wrote is theirs, "
        "not yours: comments left on your posts, other members' classroom posts, and "
        "reports or blocks filed about you are not included, and a notification records "
        "that someone commented rather than what they said. Your own private feedback "
        "thread with your teacher IS included, replies and all."
    ),
    "truncated": (
        f"Collections named in `truncated` were cut at {_EXPORT_ROW_CAP} rows; ask support "
        "for the remainder."
    ),
}


@router.get("/me/export")
def export_my_data(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Export everything this account owns as one JSON bundle (GDPR Art.15/20
    access+portability, CCPA right-to-know). What is deliberately left out, and
    why, is in the note above — and in the bundle's own `notes`, so the person
    reading the file can see the shape of it without reading this source."""
    uid = user["id"]
    truncated: list[str] = []

    def rows(name: str, sql: str, *params) -> list[dict]:
        """One capped collection. A table this build doesn't have is an empty list,
        not a failed export — and on Postgres the aborted transaction has to be
        rolled back or every read after it fails too."""
        try:
            cur = conn.execute(f"{sql} LIMIT {_EXPORT_ROW_CAP + 1}", params)
            out = [dict(r) for r in cur.fetchall()]
        except db_pg.Error:
            conn.rollback()
            return []
        if len(out) > _EXPORT_ROW_CAP:
            truncated.append(name)
            del out[_EXPORT_ROW_CAP:]
        return out

    profile = {k: user[k] for k in user.keys() if k not in ("pass_salt", "pass_hash")}
    bundle: dict = {
        "exported_at": cdb.utcnow_iso(),
        "notes": _EXPORT_NOTES,
        "profile": profile,
        # Where this account is signed in, and on what. Never the token itself.
        "sessions": rows(
            "sessions", "SELECT created_at FROM sessions WHERE user_id = ? ORDER BY created_at", uid
        ),
        "devices": rows(
            "devices",
            "SELECT platform, enabled, created_at, seen_at FROM device_tokens WHERE user_id = ?",
            uid,
        ),
        # --- The feed ---
        "posts": rows("posts", "SELECT * FROM posts WHERE user_id = ? ORDER BY id", uid),
        "comments": rows("comments", "SELECT * FROM comments WHERE user_id = ? ORDER BY id", uid),
        "likes": rows("likes", "SELECT post_id, created_at FROM likes WHERE user_id = ?", uid),
        "following": rows(
            "following", "SELECT followee_id, created_at FROM follows WHERE follower_id = ?", uid
        ),
        "followers": rows(
            "followers", "SELECT follower_id, created_at FROM follows WHERE followee_id = ?", uid
        ),
        # The inbox as the structured FACT it is stored as — who did what, when,
        # and whether it was read. Not `meta`: that carries render data lifted from
        # the other person's post (their comment's first 140 characters, their
        # piece title), which is theirs, and the rule above holds here too.
        "notifications": rows(
            "notifications",
            "SELECT id, kind, actor_id, ref, created_at, read_at FROM notifications "
            "WHERE user_id = ? ORDER BY id",
            uid,
        ),
        # --- Practice ---
        "repertoire": rows("repertoire", "SELECT * FROM repertoire WHERE user_id = ? ORDER BY id", uid),
        "practice_state": rows(
            "practice_state", "SELECT data, updated_at FROM practice_state WHERE user_id = ?", uid
        ),
        "practice_minutes": rows(
            "practice_minutes",
            "SELECT day, minutes, updated_at FROM practice_minutes WHERE user_id = ?",
            uid,
        ),
        # --- Studios ---
        "studios": rows("studios", "SELECT * FROM studios WHERE owner_id = ?", uid),
        "studio_presence": rows(
            "studio_presence", "SELECT * FROM studio_presence WHERE user_id = ?", uid
        ),
        "studio_comments": rows("studio_comments", "SELECT * FROM studio_comments WHERE user_id = ?", uid),
        # --- Classroom. A teacher owns classes and writes assignments; a student
        # ticks them done, practises them and turns in takes. Both shapes are here
        # because one account can be either.
        "classrooms_owned": rows(
            "classrooms_owned", "SELECT * FROM classrooms WHERE owner_id = ? ORDER BY id", uid
        ),
        "classroom_memberships": rows(
            "classroom_memberships", "SELECT * FROM classroom_members WHERE user_id = ?", uid
        ),
        "classroom_posts": rows(
            "classroom_posts", "SELECT * FROM classroom_posts WHERE author_id = ? ORDER BY id", uid
        ),
        "assignments_authored": rows(
            "assignments_authored", "SELECT * FROM assignments WHERE author_id = ? ORDER BY id", uid
        ),
        "assignment_done": rows(
            "assignment_done", "SELECT * FROM assignment_done WHERE user_id = ?", uid
        ),
        "assignment_practice": rows(
            "assignment_practice", "SELECT * FROM assignment_practice WHERE user_id = ?", uid
        ),
        # override_note is the teacher's mark and their reason for it, on this
        # student's own take — the half of the grade that explains the number.
        "assignment_runs": rows(
            "assignment_runs", "SELECT * FROM assignment_runs WHERE user_id = ? ORDER BY id", uid
        ),
        "assignment_comments": rows(
            "assignment_comments",
            "SELECT * FROM assignment_comments WHERE student_id = ? OR author_id = ? ORDER BY id",
            uid,
            uid,
        ),
        # --- Safety. Filed BY this account: what it reported and who it blocked.
        # Reports and blocks filed ABOUT it belong to whoever filed them.
        "blocks": rows("blocks", "SELECT blocked_id, created_at FROM user_blocks WHERE blocker_id = ?", uid),
        "reports_filed": rows(
            "reports_filed",
            "SELECT target_type, target_id, reason, note, status, created_at "
            "FROM reports WHERE reporter_id = ?",
            uid,
        ),
    }

    # The blobs, as pointers. Each path is the route that already serves that object
    # to its owner, so the export never becomes a second, unauthenticated way in.
    bundle["assignment_recordings"] = [
        dict(
            r,
            download=(
                f"/v1/community/classrooms/{r['classroom_id']}/assignments/"
                f"{r['assignment_id']}/submissions/{r['run_id']}/audio"
            ),
        )
        for r in rows(
            "assignment_recordings",
            "SELECT rec.run_id, rec.mime, rec.size_bytes, rec.created_at, "
            "r.assignment_id, a.classroom_id FROM assignment_recordings rec "
            "JOIN assignment_runs r ON r.id = rec.run_id "
            "JOIN assignments a ON a.id = r.assignment_id "
            "WHERE r.user_id = ? ORDER BY rec.run_id",
            uid,
        )
    ]
    bundle["assignment_attachments"] = [
        dict(
            r,
            download=(
                f"/v1/community/classrooms/{r['classroom_id']}/assignments/"
                f"{r['assignment_id']}/attachment"
            ),
        )
        for r in rows(
            "assignment_attachments",
            "SELECT att.assignment_id, att.filename, att.size_bytes, att.created_at, "
            "a.classroom_id FROM assignment_attachments att "
            "JOIN assignments a ON a.id = att.assignment_id "
            "WHERE att.uploaded_by = ? ORDER BY att.assignment_id",
            uid,
        )
    ]

    bundle.update(_export_side_stores(uid, truncated))
    bundle["truncated"] = truncated
    return bundle


# Same four stores delete_account erases, read instead of emptied. Keyed by the name
# the bundle uses, so a reader can line the export up against the erase.
_STUDENT_EXPORT_TABLES = {
    "skill_state": "student_skill_state",
    "skill_history": "student_skill_history",
    "progress_snapshots": "student_progress_snapshots",
    "meta": "student_meta",
    "hypotheses": "student_hypotheses",
    "experiment_assignments": "student_assignments",
    "goals": "student_goals",
    "events": "student_events",
    "teacher_notes": "student_teacher_notes",
    "recommendations": "student_recommendations",
    "rebuild_jobs": "student_rebuild_jobs",
}


def _capped(conn, truncated: list[str], name: str, sql: str, *params) -> list[dict]:
    """A capped read on a side store. A table absent from this build is an empty
    list; the rollback is what lets the next read on the same Postgres connection
    still run after that."""
    try:
        cur = conn.execute(f"{sql} LIMIT {_EXPORT_ROW_CAP + 1}", params)
        out = [dict(r) for r in cur.fetchall()]
    except Exception:  # noqa: BLE001 - absent table / unreachable store
        conn.rollback()
        return []
    if len(out) > _EXPORT_ROW_CAP:
        truncated.append(name)
        del out[_EXPORT_ROW_CAP:]
    return out


def _export_side_stores(uid: int, truncated: list[str]) -> dict:
    """Read this account out of the databases the community cascade cannot reach.

    Best-effort per store, exactly as the erase is: a student DB that is down must
    not deny someone the analytics, lessons and library halves of their export."""
    out: dict = {"student_model": {}, "analytics_events": [], "lessons": [], "library": {}}

    try:
        from ..student import store as student_store

        with closing(student_store.connect()) as sconn:
            model: dict = {
                # `payload` is the whole /analyze report, up to MAX_SESSION_BYTES a
                # session — listed here, served by the route below.
                "practice_sessions": _capped(
                    sconn,
                    truncated,
                    "practice_sessions",
                    "SELECT id, started_at, schema_version, octet_length(payload) AS bytes "
                    "FROM student_sessions WHERE user_id = ? ORDER BY started_at",
                    uid,
                ),
                "practice_sessions_download": "/v1/student/sessions",
            }
            for key, table in _STUDENT_EXPORT_TABLES.items():
                model[key] = _capped(
                    sconn, truncated, f"student_{key}",
                    f"SELECT * FROM {table} WHERE user_id = ?",  # noqa: S608
                    uid,
                )
            out["student_model"] = model
    except Exception:  # noqa: BLE001 — never let one store cost the whole export
        log.exception("student-model export failed for user %s", uid)

    try:
        from ..analytics import db as analytics_db

        with closing(analytics_db.connect()) as aconn:
            out["analytics_events"] = _capped(
                aconn, truncated, "analytics_events",
                "SELECT id, session_id, name, props, platform, app_version, client_ts, server_ts "
                "FROM events WHERE user_id = ? ORDER BY id",
                uid,
            )
    except Exception:  # noqa: BLE001
        log.exception("analytics export failed for user %s", uid)

    try:
        from ..lessons import db as lessons_db

        with closing(lessons_db.connect()) as lconn:
            # `result` IS the lesson — transcript and summary — so it is inlined
            # rather than pointed at: a job is retained for days, this file is the
            # copy the user keeps.
            out["lessons"] = _capped(
                lconn, truncated, "lessons",
                "SELECT * FROM lesson_jobs WHERE user_id = ? ORDER BY created_at",
                uid,
            )
    except Exception:  # noqa: BLE001
        log.exception("lessons export failed for user %s", uid)

    out["library"] = _export_library_data(uid, truncated)
    return out


def _export_library_data(uid: int, truncated: list[str]) -> dict:
    """The library's per-user stores — annotations, the shelf, imported scores and
    the scan index. Every one of them is a DOCUMENT under a multi-megabyte quota, so
    each is listed with its size and the route that serves it. The four tables share
    one database (see _LIBRARY_USER_TABLES), so one connection reads them all."""
    out: dict = {"marks": [], "shelf": None, "imported_scores": [], "scans": []}
    try:
        from ..library import marksdb
    except Exception:  # noqa: BLE001 - library half not present in this build
        return out

    try:
        with closing(marksdb.connect()) as lconn:
            out["marks"] = [
                dict(r, download=f"/v1/library/marks/doc?score_id={quote(r['score_id'], safe='')}")
                for r in _capped(
                    lconn, truncated, "library_marks",
                    "SELECT score_id, rev, bytes, updated_at FROM user_marks "
                    "WHERE user_id = ? ORDER BY updated_at",
                    uid,
                )
            ]
            shelf = _capped(
                lconn, truncated, "library_shelf",
                "SELECT rev, bytes, updated_at FROM user_shelf WHERE user_id = ?", uid,
            )
            out["shelf"] = dict(shelf[0], download="/v1/library/shelf") if shelf else None
            out["imported_scores"] = [
                dict(r, download=f"/v1/library/user/{r['ext_id']}/musicxml")
                for r in _capped(
                    lconn, truncated, "library_imported_scores",
                    "SELECT ext_id, title, composer, instrument, bytes, created_at "
                    "FROM user_scores WHERE user_id = ? ORDER BY created_at",
                    uid,
                )
            ]
            out["scans"] = [
                dict(r, download=f"/v1/library/scans/{r['scan_id']}")
                for r in _capped(
                    lconn, truncated, "library_scans",
                    "SELECT scan_id, bytes, created_at FROM user_scan_files "
                    "WHERE user_id = ? ORDER BY created_at",
                    uid,
                )
            ]
    except Exception:  # noqa: BLE001
        log.exception("library export failed for user %s", uid)
    return out


@router.get("/username-available")
def username_available(
    request: Request,
    username: str = Query(default="", max_length=80),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Is this username free to claim? Drives the live check in the sign-up and
    change-username UIs. Returns ``available`` plus a human ``reason``.

    Anonymous, because sign-up needs it — but not free. It used to be on the
    premise that username existence was public anyway; since profiles and search
    went sign-in-only and consent-filtered, and follow() learned to answer for a
    hidden child exactly as for a missing handle, this was the one route left
    that would confirm every account in the table, children's included, to an
    unauthenticated script at wire speed with no session to tie it to. A live
    check types a handful of candidates a minute; a walk of the handle space
    types thousands, so a per-source budget separates the two.

    "Source" is the account when there is one and the address only when there is
    not. The signed-in caller is the profile editor's live check, and keying that on
    the IP is the school-NAT lockout the class-join brake was cured of: a class of
    pupils renaming their handles from one egress address burned the shared budget
    in minutes, and every later pupil was told their handle was unavailable — the
    429 text shown as the reason. A session is a better key than an address anyway:
    it names who is walking.
    """
    if viewer_row is not None:
        _rate_reserve(f"uname:user:{viewer_row['id']}", _USERNAME_CHECK_MAX, 3600.0)
    else:
        _rate_reserve(f"uname:ip:{_client_ip(request)}", _USERNAME_CHECK_MAX, 3600.0)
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
    content_filter.assert_clean(name, field="username")  # as /register does
    if name != user["username"]:
        try:
            conn.execute("UPDATE users SET username = ? WHERE id = ?", (name, user["id"]))
        except db_pg.IntegrityError:
            conn.rollback()
            raise HTTPException(status_code=409, detail="that username is taken")
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _profile(conn, fresh, fresh)
