"""Postgres persistence for the Student Model.

Its own database (``TENTACLE_STUDENT_DB``, falling back to ``DATABASE_URL``),
distinct from community and analytics, using the shared ``app.db_pg`` adapter so
the operational story is identical. User ids reference the community ``users``
table logically, but there is no cross-database FK — deletion is handled
explicitly via ``delete_user_data`` (call it from the account-deletion path).

All tables are prefixed ``student_`` because the stores may share one database
(the ``DATABASE_URL`` fallback): community already owns ``sessions`` and
``assignments``, and a bare name would collide.

Layout = event sourcing in miniature:

- ``student_sessions``            append-only log, full PracticeSession JSON. Source of truth.
- ``student_skill_state``         current SkillEstimate per (user, skill). Projection.
- ``student_skill_history``       per-session observation time series. Projection.
- ``student_progress_snapshots``  daily whole-profile snapshots. Projection.
- ``student_hypotheses``          behavioral beliefs recomputed from the log. Projection.
- ``student_assignments``         n-of-1 experiment-arm ledger — what the system
  *assigned* (an action log like sessions, NOT a projection: it survives
  rebuilds, or replayed analyses would lose their experiments).
- ``student_meta``                LearningProfile + PerformanceStatistics per user. Projection.
- ``student_goals`` / ``student_teacher_notes`` / ``student_recommendations``
  user-authored / engine-authored documents (not derivable from the log, so not
  projections).

Projections are disposable: ``clear_projections`` + replaying ``sessions``
through an updater rebuilds them (see ``service.rebuild``). That property is
the whole point — smarter future engines re-derive the model from raw history.
"""

from __future__ import annotations

import json

from .. import db_pg
from .model import (
    Goal,
    LearningHypothesis,
    LearningProfile,
    PerformanceStatistics,
    PracticeSession,
    ProgressSnapshot,
    Recommendation,
    SkillEstimate,
    StudentEvent,
    TeacherNote,
    now_iso,
)

def connect(dsn: str | None = None) -> db_pg.Conn:
    # Read env at call time (not import) so tests/config can override it; init
    # runs once per process per DSN (see db_pg.connect).
    return db_pg.connect(db_pg.resolve_dsn(dsn, "TENTACLE_STUDENT_DB"), init_db)


def init_db(conn: db_pg.Conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS student_sessions (
            id             TEXT PRIMARY KEY,
            user_id        INTEGER NOT NULL,
            started_at     TEXT NOT NULL,
            payload        TEXT NOT NULL,
            schema_version INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_student_sessions_user
            ON student_sessions(user_id, started_at DESC);

        CREATE TABLE IF NOT EXISTS student_skill_state (
            user_id    INTEGER NOT NULL,
            skill_id   TEXT NOT NULL,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, skill_id)
        );

        CREATE TABLE IF NOT EXISTS student_skill_history (
            user_id     INTEGER NOT NULL,
            skill_id    TEXT NOT NULL,
            observed_at TEXT NOT NULL,
            level       REAL,
            confidence  REAL,
            session_id  TEXT NOT NULL,
            obs_value   REAL,      -- the RAW observed value this session (pre-fold)
            weight      REAL,      -- evidence weight of that observation
            source      TEXT       -- modality: graded_take | passive_studio | teacher | vision
        );
        CREATE INDEX IF NOT EXISTS idx_student_skill_history_user
            ON student_skill_history(user_id, skill_id, observed_at);

        CREATE TABLE IF NOT EXISTS student_progress_snapshots (
            id       TEXT PRIMARY KEY,
            user_id  INTEGER NOT NULL,
            taken_at TEXT NOT NULL,
            payload  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_student_snapshots_user
            ON student_progress_snapshots(user_id, taken_at DESC);

        CREATE TABLE IF NOT EXISTS student_meta (
            user_id          INTEGER PRIMARY KEY,
            learning_profile TEXT NOT NULL DEFAULT '{}',
            stats            TEXT NOT NULL DEFAULT '{}',
            updated_at       TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS student_hypotheses (
            user_id    INTEGER NOT NULL,
            id         TEXT NOT NULL,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
        );

        CREATE TABLE IF NOT EXISTS student_assignments (
            user_id    INTEGER NOT NULL,
            day        TEXT NOT NULL,
            experiment TEXT NOT NULL,
            arm        TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (user_id, day, experiment)
        );

        CREATE TABLE IF NOT EXISTS student_goals (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            status     TEXT NOT NULL,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_student_goals_user ON student_goals(user_id, status);

        CREATE TABLE IF NOT EXISTS student_events (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            kind       TEXT NOT NULL,
            starts_on  TEXT NOT NULL,
            ends_on    TEXT,
            weekday    INTEGER,
            status     TEXT NOT NULL,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        -- Indexed by DATE, not just status: the planner's question is always
        -- "what's coming up", which a (user_id, status) index can't answer.
        CREATE INDEX IF NOT EXISTS idx_student_events_user
            ON student_events(user_id, starts_on);

        CREATE TABLE IF NOT EXISTS student_teacher_notes (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            payload    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_student_notes_user ON student_teacher_notes(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS student_recommendations (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            status     TEXT NOT NULL,
            created_at TEXT NOT NULL,
            payload    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_student_recs_user ON student_recommendations(user_id, status, created_at DESC);

        -- Durable rebuild jobs. A rebuild replays the whole session log, so it
        -- runs in a background thread and the client polls this row for status.
        -- Same durability story as lesson_jobs: a job left queued/running after a
        -- restart is reconciled to "interrupted" on boot (see jobs.reclaim_orphans).
        CREATE TABLE IF NOT EXISTS student_rebuild_jobs (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER,
            status     TEXT NOT NULL DEFAULT 'queued',   -- queued|running|done|error
            result     TEXT,                             -- {"replayed_sessions": N} when done
            error      TEXT,
            error_kind TEXT NOT NULL DEFAULT '',         -- ''|interrupted|failed
            created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        -- Serves both the boot-time orphan scan (by status) and the "is one already
        -- running for this user?" coalescing check.
        CREATE INDEX IF NOT EXISTS idx_student_rebuild_jobs_active
            ON student_rebuild_jobs(user_id, status);
        """
    )


def configured() -> bool:
    """Is a student DB actually pointed at? reclaim_orphans runs at every boot and
    an unset DSN would block the pool rather than raise (see db_pg / lessons.db)."""
    return bool(db_pg.resolve_dsn(None, "TENTACLE_STUDENT_DB"))


# ---------------------------------------------------------------------------
# Sessions (event log)
# ---------------------------------------------------------------------------


# How many sessions a full-log walk pulls back per round trip. It has to be a
# walk and not one SELECT: db_pg hands back a plain client-side psycopg cursor,
# which has buffered EVERY row before the generator below yields its first one,
# so "SELECT payload ... WHERE user_id = ?" materialises an account's entire log
# at once — and one session may be MAX_SESSION_BYTES (api.py) of free-form
# payload. Keyset pagination on the (started_at, id) replay order keeps at most
# one page of raw payloads alive; small because the page size, not the log size,
# is what now bounds the peak.
_SESSION_PAGE = 20


def insert_session(conn: db_pg.Conn, session: PracticeSession) -> None:
    conn.execute(
        "INSERT INTO student_sessions (id, user_id, started_at, payload, schema_version)"
        " VALUES (?, ?, ?, ?, ?)",
        (session.id, session.user_id, session.started_at,
         json.dumps(session.to_dict()), session.schema_version),
    )


# The keys of a session row the service owns. Everything else in the payload is
# what the client sent, and append-only.
_DERIVED_SESSION_KEYS = ("summary", "recommendation_ids")


def update_session(conn: db_pg.Conn, session: PracticeSession) -> None:
    """Write the service-derived fields (summary / recommendation_ids) back into
    a stored session; raw client-supplied content is append-only.

    A merge into the stored JSON, not a rewrite of it from the dataclass. The
    dataclass drops keys it does not declare (model._from: a tolerant READ), so
    writing ``to_dict()`` back over the row would strip from the log any field a
    newer build had added — and a rebuild rewrites every row this way. That is
    the state a rollback puts the server in: the previous image running against
    rows the newer one wrote, with a rebuild the one thing an operator reaches
    for on a bad deploy. The log is the source of truth, and one replay on the
    older build must not trim it. The extra read is one row the caller has just
    folded; the rebuild's walk already holds a page of them.
    """
    row = conn.execute(
        "SELECT payload FROM student_sessions WHERE id = ?", (session.id,)
    ).fetchone()
    fresh = session.to_dict()
    stored = json.loads(row["payload"]) if row else fresh
    for key in _DERIVED_SESSION_KEYS:
        stored[key] = fresh[key]
    conn.execute(
        "UPDATE student_sessions SET payload = ? WHERE id = ?",
        (json.dumps(stored), session.id),
    )


def get_session(conn: db_pg.Conn, user_id: int, session_id: str) -> PracticeSession | None:
    row = conn.execute(
        "SELECT payload FROM student_sessions WHERE id = ? AND user_id = ?", (session_id, user_id)
    ).fetchone()
    return PracticeSession.from_dict(json.loads(row["payload"])) if row else None


def list_sessions(
    conn: db_pg.Conn, user_id: int, limit: int = 20, before: str | None = None
) -> list[PracticeSession]:
    q = "SELECT payload FROM student_sessions WHERE user_id = ?"
    args: list = [user_id]
    if before:
        q += " AND started_at < ?"
        args.append(before)
    q += " ORDER BY started_at DESC LIMIT ?"
    args.append(max(1, min(int(limit), 200)))
    rows = conn.execute(q, args).fetchall()
    return [PracticeSession.from_dict(json.loads(r["payload"])) for r in rows]


def probe_tagged_sessions(
    conn: db_pg.Conn, user_id: int, limit: int = 500
) -> list[PracticeSession]:
    """Every session carrying a ``metadata.diagnostic_probe`` tag, from the WHOLE log.

    Diagnostic completion cannot be read off a page of recent sessions. It used to be:
    ``/student/diagnostic`` asked for the newest 50 and scanned those for probe tags.
    A student who finishes the placement probes and then simply keeps practising posts
    a session per graded take, per studio session and per bow warm-up, so after a
    couple of weeks the three probe sessions fall out of that window — completion
    reverts to zero and onboarding starts asking them to sit the placement test again,
    for ever, with their answers still in the database the whole time.

    Matched with LIKE on the serialized payload rather than a JSON operator so the
    query is the same on sqlite and Postgres; the tag is then re-checked properly
    after parsing, so a payload that merely contains the word cannot fake a probe.
    Ordered oldest-first because the probes are an onboarding act, and bounded so a
    user who posts many sessions mentioning the tag can't turn this into a full scan.
    """
    rows = conn.execute(
        "SELECT payload FROM student_sessions WHERE user_id = ? "
        "AND payload LIKE '%\"diagnostic_probe\"%' ORDER BY started_at ASC LIMIT ?",
        (user_id, max(1, min(int(limit), 1000))),
    ).fetchall()
    return [PracticeSession.from_dict(json.loads(r["payload"])) for r in rows]


def session_count(conn: db_pg.Conn, user_id: int) -> int:
    """How many sessions this account has logged (the per-user cap's input)."""
    return conn.execute(
        "SELECT COUNT(*) FROM student_sessions WHERE user_id = ?", (user_id,)
    ).fetchone()[0]


def iter_sessions_oldest_first(conn: db_pg.Conn, user_id: int):
    """Replay order for rebuilds, walked a page at a time (see _SESSION_PAGE).

    Callers get the same one-session-at-a-time stream as before; what changed is
    that the payloads behind it arrive in pages instead of all at once. Ingest
    reads its own uncommitted session here, so the walk must stay inside the
    caller's transaction — it is a sequence of ordinary reads on `conn`, not a
    separate snapshot. Rewriting a visited row (update_session) is safe: the
    keyset is (started_at, id) and neither ever changes."""
    last_at, last_id = "", ""
    while True:
        rows = conn.execute(
            "SELECT id, started_at, payload FROM student_sessions"
            " WHERE user_id = ? AND (started_at, id) > (?, ?)"
            " ORDER BY started_at ASC, id ASC LIMIT ?",
            (user_id, last_at, last_id, _SESSION_PAGE),
        ).fetchall()
        if not rows:
            return
        last_at, last_id = rows[-1]["started_at"], rows[-1]["id"]
        for row in rows:
            # pop, so this row's raw JSON is collectable as soon as it is parsed
            # rather than being pinned until the whole page is done.
            yield PracticeSession.from_dict(json.loads(row.pop("payload")))


# ---------------------------------------------------------------------------
# Skill state + history (projections)
# ---------------------------------------------------------------------------


def get_skill_state(conn: db_pg.Conn, user_id: int) -> dict[str, SkillEstimate]:
    rows = conn.execute(
        "SELECT payload FROM student_skill_state WHERE user_id = ?", (user_id,)
    ).fetchall()
    out: dict[str, SkillEstimate] = {}
    for r in rows:
        est = SkillEstimate.from_dict(json.loads(r["payload"]))
        out[est.skill_id] = est
    return out


def put_skill_estimate(conn: db_pg.Conn, user_id: int, est: SkillEstimate) -> None:
    conn.execute(
        "INSERT INTO student_skill_state (user_id, skill_id, payload, updated_at)"
        " VALUES (?, ?, ?, ?)"
        " ON CONFLICT (user_id, skill_id) DO UPDATE SET payload = excluded.payload,"
        " updated_at = excluded.updated_at",
        (user_id, est.skill_id, json.dumps(est.to_dict()), now_iso()),
    )


def append_skill_history(
    conn: db_pg.Conn,
    user_id: int,
    est: SkillEstimate,
    session_id: str,
    obs: tuple[float, float, str] | None = None,
) -> None:
    """Journal the post-fold estimate plus the RAW observation (value, weight,
    source) that produced it — so the evidence layer stays inspectable, not
    just the projected level."""
    obs_value, weight, source = obs if obs is not None else (None, None, None)
    conn.execute(
        "INSERT INTO student_skill_history"
        " (user_id, skill_id, observed_at, level, confidence, session_id, obs_value, weight, source)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (user_id, est.skill_id, est.last_observed_at or now_iso(),
         est.level, est.confidence, session_id, obs_value, weight, source),
    )


# Server-side ceiling on a requested history page, so a hand-rolled query string
# cannot ask for the whole table (mirrors the clamps on list_sessions and
# recent_skill_points).
_MAX_HISTORY_POINTS = 2000


def skill_history(
    conn: db_pg.Conn, user_id: int, since: str | None = None, skill_id: str | None = None,
    limit: int | None = None,
) -> dict[str, list[dict]]:
    """skill_id -> [{"at","level","confidence","obs_value","weight","source"}] oldest first.

    ``skill_id`` narrows the read to one skill. One chart wants one series, and
    this table grows with lifetime practice across ~15 skills — pulling all of it
    to keep a fifteenth was the cost of a Python-side filter.

    ``limit`` keeps the NEWEST rows and still returns them oldest-first, so a
    caller that asks for a series gets a bounded one instead of every observation
    an account has ever produced. Left None for the engine callers, which are
    reading the whole record to judge it and are bounded by the analysis they
    feed rather than by a page size.

    It is a page of ONE series, so it requires ``skill_id``. Applied to the
    all-skills read the LIMIT would fall on the combined result set, silently
    truncating each skill's series to an arbitrary fraction of itself and dropping
    quiet skills out of the dict entirely — and the ordering could no longer use
    idx_student_skill_history_user (user_id, skill_id, observed_at), so Postgres
    would sort the account's whole table to do it."""
    if limit is not None and not skill_id:
        raise ValueError("skill_history(limit=...) pages one series: pass skill_id too")
    q = ("SELECT skill_id, observed_at, level, confidence, obs_value, weight, source"
         " FROM student_skill_history WHERE user_id = ?")
    args: list = [user_id]
    if since:
        q += " AND observed_at >= ?"
        args.append(since)
    if skill_id:
        q += " AND skill_id = ?"
        args.append(skill_id)
    if limit is None:
        rows = conn.execute(q + " ORDER BY observed_at ASC", args)
    else:
        # Newest first so the cap drops the OLDEST points, then flipped back — a
        # trend is read off the recent end, and "the first 500 observations of my
        # life" is not a series anyone wants.
        q += " ORDER BY observed_at DESC LIMIT ?"
        args.append(max(1, min(int(limit), _MAX_HISTORY_POINTS)))
        rows = reversed(conn.execute(q, args).fetchall())
    out: dict[str, list[dict]] = {}
    for r in rows:
        out.setdefault(r["skill_id"], []).append(
            {"at": r["observed_at"], "level": r["level"], "confidence": r["confidence"],
             "obs_value": r["obs_value"], "weight": r["weight"], "source": r["source"]}
        )
    return out


def recent_skill_points(
    conn: db_pg.Conn, user_id: int, skill_id: str, limit: int = 80
) -> list[tuple[str, float]]:
    """The most recent (observed_at, level) points for one skill, oldest first —
    the input to a learning-velocity (trend) fit. The cap is generous because a
    heavy-sampling practicer can log many points per day; trend_per_week then
    clips to a trailing time window."""
    rows = conn.execute(
        "SELECT observed_at, level FROM student_skill_history"
        " WHERE user_id = ? AND skill_id = ? AND level IS NOT NULL"
        " ORDER BY observed_at DESC LIMIT ?",
        (user_id, skill_id, max(2, min(int(limit), 500))),
    ).fetchall()
    return [(r["observed_at"], r["level"]) for r in reversed(rows)]


# ---------------------------------------------------------------------------
# Meta (learning profile + stats), snapshots
# ---------------------------------------------------------------------------


def get_meta(conn: db_pg.Conn, user_id: int) -> tuple[LearningProfile, PerformanceStatistics]:
    row = conn.execute(
        "SELECT learning_profile, stats FROM student_meta WHERE user_id = ?", (user_id,)
    ).fetchone()
    if row is None:
        return LearningProfile(), PerformanceStatistics()
    return (
        LearningProfile.from_dict(json.loads(row["learning_profile"])),
        PerformanceStatistics.from_dict(json.loads(row["stats"])),
    )


def put_meta(
    conn: db_pg.Conn,
    user_id: int,
    learning: LearningProfile | None = None,
    stats: PerformanceStatistics | None = None,
) -> None:
    cur_learning, cur_stats = get_meta(conn, user_id)
    learning = learning if learning is not None else cur_learning
    stats = stats if stats is not None else cur_stats
    conn.execute(
        "INSERT INTO student_meta (user_id, learning_profile, stats, updated_at)"
        " VALUES (?, ?, ?, ?)"
        " ON CONFLICT (user_id) DO UPDATE SET learning_profile = excluded.learning_profile,"
        " stats = excluded.stats, updated_at = excluded.updated_at",
        (user_id, json.dumps(learning.to_dict()), json.dumps(stats.to_dict()), now_iso()),
    )


def replace_hypotheses(
    conn: db_pg.Conn, user_id: int, hyps: list[LearningHypothesis]
) -> None:
    """The behavior engine recomputes the full set each time (see interfaces),
    so persistence is a wholesale swap — no per-row merge semantics to get wrong."""
    conn.execute("DELETE FROM student_hypotheses WHERE user_id = ?", (user_id,))
    conn.executemany(
        "INSERT INTO student_hypotheses (user_id, id, payload, updated_at) VALUES (?, ?, ?, ?)",
        [(user_id, h.id, json.dumps(h.to_dict()), h.updated_at or now_iso()) for h in hyps],
    )


def list_hypotheses(conn: db_pg.Conn, user_id: int) -> list[LearningHypothesis]:
    rows = conn.execute(
        "SELECT payload FROM student_hypotheses WHERE user_id = ? ORDER BY id", (user_id,)
    ).fetchall()
    return [LearningHypothesis.from_dict(json.loads(r["payload"])) for r in rows]


def record_assignment(
    conn: db_pg.Conn, user_id: int, day: str, experiment: str, arm: str
) -> None:
    """Journal an experiment-arm assignment. First write per (user, day,
    experiment) wins — re-requesting a plan the same day can't flip the arm."""
    conn.execute(
        "INSERT INTO student_assignments (user_id, day, experiment, arm, created_at)"
        " VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT (user_id, day, experiment) DO NOTHING",
        (user_id, day, experiment, arm, now_iso()),
    )


def list_assignments(conn: db_pg.Conn, user_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT day, experiment, arm FROM student_assignments WHERE user_id = ? ORDER BY day",
        (user_id,),
    ).fetchall()
    return [{"day": r["day"], "experiment": r["experiment"], "arm": r["arm"]} for r in rows]


def insert_snapshot(conn: db_pg.Conn, user_id: int, snap: ProgressSnapshot) -> None:
    conn.execute(
        "INSERT INTO student_progress_snapshots (id, user_id, taken_at, payload) VALUES (?, ?, ?, ?)",
        (snap.id, user_id, snap.taken_at, json.dumps(snap.to_dict())),
    )


def latest_snapshot_day(conn: db_pg.Conn, user_id: int) -> str | None:
    """The calendar day the newest snapshot stands for — the student's day when
    the session that took it carried one, else the UTC day of the stamp, which
    is all an older row has. The ingest compares this against the incoming
    session's ``day_key`` to keep snapshots to one a day; comparing the stamp's
    UTC day against a local day would mismatch on every session near midnight
    and take a snapshot twice, or skip one."""
    row = conn.execute(
        "SELECT taken_at, payload FROM student_progress_snapshots WHERE user_id = ?"
        " ORDER BY taken_at DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    if not row:
        return None
    try:
        day = json.loads(row["payload"]).get("day")
    except (ValueError, AttributeError):
        day = None
    return day or row["taken_at"][:10]


def list_snapshots(conn: db_pg.Conn, user_id: int, limit: int = 60) -> list[ProgressSnapshot]:
    rows = conn.execute(
        "SELECT payload FROM student_progress_snapshots WHERE user_id = ?"
        " ORDER BY taken_at DESC LIMIT ?",
        (user_id, max(1, min(int(limit), 366))),
    ).fetchall()
    return [ProgressSnapshot.from_dict(json.loads(r["payload"])) for r in rows]


# ---------------------------------------------------------------------------
# Goals, teacher notes, recommendations
# ---------------------------------------------------------------------------


# Ceiling on one document read. Goals and events are on the model-load path
# (service.get_model), so without a LIMIT the cost of every /student/* read and
# every ingest was proportional to how many an account had ever posted — and a
# POST is a new row each time. Same clamp the recommendation and note reads
# already had; the count cap (api.MAX_DOCUMENTS_PER_USER) bounds the table, this
# bounds what one request materialises from it whatever the table holds.
_MAX_DOCUMENTS = 200

# The tables a per-user document count may be asked of — a closed set, because
# the name is interpolated into SQL.
_DOCUMENT_TABLES = frozenset({"student_goals", "student_events", "student_teacher_notes"})


def document_count(conn: db_pg.Conn, table: str, user_id: int) -> int:
    """How many rows of one document kind this account holds (the count cap's input)."""
    if table not in _DOCUMENT_TABLES:
        raise ValueError(f"not a document table: {table!r}")
    return conn.execute(
        f"SELECT COUNT(*) FROM {table} WHERE user_id = ?", (user_id,)  # noqa: S608
    ).fetchone()[0]


def put_goal(conn: db_pg.Conn, user_id: int, goal: Goal) -> None:
    conn.execute(
        "INSERT INTO student_goals (id, user_id, status, payload, updated_at) VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT (id) DO UPDATE SET status = excluded.status,"
        " payload = excluded.payload, updated_at = excluded.updated_at",
        (goal.id, user_id, goal.status, json.dumps(goal.to_dict()), now_iso()),
    )


def get_goal(conn: db_pg.Conn, user_id: int, goal_id: str) -> Goal | None:
    row = conn.execute(
        "SELECT payload FROM student_goals WHERE id = ? AND user_id = ?", (goal_id, user_id)
    ).fetchone()
    return Goal.from_dict(json.loads(row["payload"])) if row else None


def list_goals(
    conn: db_pg.Conn, user_id: int, status: str | None = None, limit: int = _MAX_DOCUMENTS
) -> list[Goal]:
    """Most recently touched first; the clamp keeps those (see _MAX_DOCUMENTS)."""
    q, args = "SELECT payload FROM student_goals WHERE user_id = ?", [user_id]
    if status:
        q += " AND status = ?"
        args.append(status)
    q += " ORDER BY updated_at DESC LIMIT ?"
    args.append(max(1, min(int(limit), _MAX_DOCUMENTS)))
    return [Goal.from_dict(json.loads(r["payload"])) for r in conn.execute(q, args)]


def put_event(conn: db_pg.Conn, user_id: int, event: StudentEvent) -> None:
    conn.execute(
        "INSERT INTO student_events"
        " (id, user_id, kind, starts_on, ends_on, weekday, status, payload, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        " ON CONFLICT (id) DO UPDATE SET kind = excluded.kind,"
        " starts_on = excluded.starts_on, ends_on = excluded.ends_on,"
        " weekday = excluded.weekday, status = excluded.status,"
        " payload = excluded.payload, updated_at = excluded.updated_at",
        (event.id, user_id, event.kind, event.starts_on, event.ends_on, event.weekday,
         event.status, json.dumps(event.to_dict()), now_iso()),
    )


def get_event(conn: db_pg.Conn, user_id: int, event_id: str) -> StudentEvent | None:
    row = conn.execute(
        "SELECT payload FROM student_events WHERE id = ? AND user_id = ?", (event_id, user_id)
    ).fetchone()
    return StudentEvent.from_dict(json.loads(row["payload"])) if row else None


def list_events(
    conn: db_pg.Conn, user_id: int, status: str | None = None, kind: str | None = None,
    limit: int = _MAX_DOCUMENTS,
) -> list[StudentEvent]:
    """Events soonest-first. Recurring ones sort by their first occurrence, which
    is fine — the planner resolves the *next* occurrence from ``weekday``. The
    clamp keeps the soonest (see _MAX_DOCUMENTS), which is what the plan reads."""
    q, args = "SELECT payload FROM student_events WHERE user_id = ?", [user_id]
    if status:
        q += " AND status = ?"
        args.append(status)
    if kind:
        q += " AND kind = ?"
        args.append(kind)
    q += " ORDER BY starts_on ASC LIMIT ?"
    args.append(max(1, min(int(limit), _MAX_DOCUMENTS)))
    return [StudentEvent.from_dict(json.loads(r["payload"])) for r in conn.execute(q, args)]


def insert_teacher_note(conn: db_pg.Conn, user_id: int, note: TeacherNote) -> None:
    conn.execute(
        "INSERT INTO student_teacher_notes (id, user_id, created_at, payload) VALUES (?, ?, ?, ?)",
        (note.id, user_id, note.created_at, json.dumps(note.to_dict())),
    )


def list_teacher_notes(conn: db_pg.Conn, user_id: int, limit: int = 50) -> list[TeacherNote]:
    rows = conn.execute(
        "SELECT payload FROM student_teacher_notes WHERE user_id = ?"
        " ORDER BY created_at DESC LIMIT ?",
        (user_id, max(1, min(int(limit), 200))),
    ).fetchall()
    return [TeacherNote.from_dict(json.loads(r["payload"])) for r in rows]


def put_recommendation(conn: db_pg.Conn, user_id: int, rec: Recommendation) -> None:
    conn.execute(
        "INSERT INTO student_recommendations (id, user_id, status, created_at, payload)"
        " VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT (id) DO UPDATE SET status = excluded.status, payload = excluded.payload",
        (rec.id, user_id, rec.status, rec.created_at, json.dumps(rec.to_dict())),
    )


def get_recommendation(conn: db_pg.Conn, user_id: int, rec_id: str) -> Recommendation | None:
    row = conn.execute(
        "SELECT payload FROM student_recommendations WHERE id = ? AND user_id = ?", (rec_id, user_id)
    ).fetchone()
    return Recommendation.from_dict(json.loads(row["payload"])) if row else None


def list_recommendations(
    conn: db_pg.Conn, user_id: int, status: str | None = "open", limit: int = 50
) -> list[Recommendation]:
    q, args = "SELECT payload FROM student_recommendations WHERE user_id = ?", [user_id]
    if status:
        q += " AND status = ?"
        args.append(status)
    q += " ORDER BY created_at DESC, id LIMIT ?"
    args.append(max(1, min(int(limit), 200)))
    recs = [Recommendation.from_dict(json.loads(r["payload"])) for r in conn.execute(q, args)]
    # Highest urgency first. SQLite happened to preserve the engine's insertion
    # (priority) order on created_at ties; Postgres makes tie order arbitrary, so
    # rank explicitly. Stable sort keeps recency order within equal priorities.
    recs.sort(key=lambda r: r.priority, reverse=True)
    return recs


# ---------------------------------------------------------------------------
# Rebuild + privacy
# ---------------------------------------------------------------------------


def clear_projections(conn: db_pg.Conn, user_id: int) -> None:
    """Drop everything derivable from the session log (keeps sessions, goals,
    events, notes, and the learning profile — those are not projections)."""
    conn.execute("DELETE FROM student_skill_state WHERE user_id = ?", (user_id,))
    conn.execute("DELETE FROM student_skill_history WHERE user_id = ?", (user_id,))
    conn.execute("DELETE FROM student_progress_snapshots WHERE user_id = ?", (user_id,))
    conn.execute("DELETE FROM student_hypotheses WHERE user_id = ?", (user_id,))
    learning, _ = get_meta(conn, user_id)
    put_meta(conn, user_id, learning=learning, stats=PerformanceStatistics())
    # Engine-minted recommendations are re-derived on replay; user-set statuses
    # ("done"/"dismissed") are kept so a rebuild never resurrects dismissed advice.
    conn.execute("DELETE FROM student_recommendations WHERE user_id = ? AND status = 'open'", (user_id,))


def delete_user_data(conn: db_pg.Conn, user_id: int) -> None:
    """Full erase for account deletion / privacy requests."""
    # student_rebuild_jobs belongs here too: its rows carry user_id, so leaving
    # them behind means an erased account is still named in the job table.
    for table in ("student_sessions", "student_skill_state", "student_skill_history",
                  "student_progress_snapshots", "student_hypotheses", "student_assignments",
                  "student_meta", "student_goals", "student_events",
                  "student_teacher_notes", "student_recommendations",
                  "student_rebuild_jobs"):
        conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))  # noqa: S608
