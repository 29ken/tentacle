"""SQLite persistence for the Student Model.

Its own database (``TENTACLE_STUDENT_DB``), distinct from community and
analytics, mirroring their connection setup (WAL, busy_timeout) so the
operational story is identical. User ids reference the community ``users``
table logically, but there is no cross-database FK — deletion is handled
explicitly via ``delete_user_data`` (call it from the account-deletion path).

Layout = event sourcing in miniature:

- ``sessions``            append-only log, full PracticeSession JSON. Source of truth.
- ``skill_state``         current SkillEstimate per (user, skill). Projection.
- ``skill_history``       per-session observation time series. Projection.
- ``progress_snapshots``  daily whole-profile snapshots. Projection.
- ``hypotheses``          behavioral beliefs recomputed from the log. Projection.
- ``assignments``         n-of-1 experiment-arm ledger — what the system
  *assigned* (an action log like sessions, NOT a projection: it survives
  rebuilds, or replayed analyses would lose their experiments).
- ``student_meta``        LearningProfile + PerformanceStatistics per user. Projection.
- ``goals`` / ``teacher_notes`` / ``recommendations``  user-authored / engine-authored
  documents (not derivable from sessions, so not projections).

Projections are disposable: ``clear_projections`` + replaying ``sessions``
through an updater rebuilds them (see ``service.rebuild``). That property is
the whole point — smarter future engines re-derive the model from raw history.
"""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

from .model import (
    Goal,
    LearningHypothesis,
    LearningProfile,
    PerformanceStatistics,
    PracticeSession,
    ProgressSnapshot,
    Recommendation,
    SkillEstimate,
    TeacherNote,
    now_iso,
)

_FALLBACK_DB_PATH = Path(__file__).resolve().parent.parent.parent / "_student" / "student.db"


def _resolve_db_path(db_path: str | Path | None = None) -> Path:
    if db_path is not None:
        return Path(db_path)
    env = os.environ.get("TENTACLE_STUDENT_DB")
    return Path(env) if env else _FALLBACK_DB_PATH


def connect(db_path: str | Path | None = None) -> sqlite3.Connection:
    path = _resolve_db_path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # check_same_thread=False for the same reason as the community DB: FastAPI runs
    # each sync dependency on its own threadpool thread, sequentially, so one
    # request's connection legitimately hops threads without concurrent use.
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000")
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
    except sqlite3.Error:
        pass
    init_db(conn)
    return conn


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS sessions (
            id             TEXT PRIMARY KEY,
            user_id        INTEGER NOT NULL,
            started_at     TEXT NOT NULL,
            payload        TEXT NOT NULL,
            schema_version INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user
            ON sessions(user_id, started_at DESC);

        CREATE TABLE IF NOT EXISTS skill_state (
            user_id    INTEGER NOT NULL,
            skill_id   TEXT NOT NULL,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, skill_id)
        );

        CREATE TABLE IF NOT EXISTS skill_history (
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
        CREATE INDEX IF NOT EXISTS idx_skill_history_user
            ON skill_history(user_id, skill_id, observed_at);

        CREATE TABLE IF NOT EXISTS progress_snapshots (
            id       TEXT PRIMARY KEY,
            user_id  INTEGER NOT NULL,
            taken_at TEXT NOT NULL,
            payload  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_snapshots_user
            ON progress_snapshots(user_id, taken_at DESC);

        CREATE TABLE IF NOT EXISTS student_meta (
            user_id          INTEGER PRIMARY KEY,
            learning_profile TEXT NOT NULL DEFAULT '{}',
            stats            TEXT NOT NULL DEFAULT '{}',
            updated_at       TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS hypotheses (
            user_id    INTEGER NOT NULL,
            id         TEXT NOT NULL,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
        );

        CREATE TABLE IF NOT EXISTS assignments (
            user_id    INTEGER NOT NULL,
            day        TEXT NOT NULL,
            experiment TEXT NOT NULL,
            arm        TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (user_id, day, experiment)
        );

        CREATE TABLE IF NOT EXISTS goals (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            status     TEXT NOT NULL,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(user_id, status);

        CREATE TABLE IF NOT EXISTS teacher_notes (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            payload    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notes_user ON teacher_notes(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS recommendations (
            id         TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            status     TEXT NOT NULL,
            created_at TEXT NOT NULL,
            payload    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_recs_user ON recommendations(user_id, status, created_at DESC);
        """
    )
    _add_columns(conn, "skill_history",
                 {"obs_value": "REAL", "weight": "REAL", "source": "TEXT"})
    conn.commit()


def _add_columns(conn: sqlite3.Connection, table: str, cols: dict[str, str]) -> None:
    """Idempotently add columns to an existing table (SQLite has no
    ``ADD COLUMN IF NOT EXISTS``). New columns are nullable, so pre-existing
    rows read as NULL — fine here since these are projection tables a rebuild
    repopulates. ``table``/``cols`` are code constants, never user input."""
    have = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}  # noqa: S608
    for name, decl in cols.items():
        if name not in have:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")  # noqa: S608


# ---------------------------------------------------------------------------
# Sessions (event log)
# ---------------------------------------------------------------------------


def insert_session(conn: sqlite3.Connection, session: PracticeSession) -> None:
    conn.execute(
        "INSERT INTO sessions (id, user_id, started_at, payload, schema_version)"
        " VALUES (?, ?, ?, ?, ?)",
        (session.id, session.user_id, session.started_at,
         json.dumps(session.to_dict()), session.schema_version),
    )


def update_session(conn: sqlite3.Connection, session: PracticeSession) -> None:
    """Only for service-derived fields (summary / recommendation_ids) at ingest;
    raw client-supplied content is append-only by convention."""
    conn.execute(
        "UPDATE sessions SET payload = ? WHERE id = ?",
        (json.dumps(session.to_dict()), session.id),
    )


def list_sessions(
    conn: sqlite3.Connection, user_id: int, limit: int = 20, before: str | None = None
) -> list[PracticeSession]:
    q = "SELECT payload FROM sessions WHERE user_id = ?"
    args: list = [user_id]
    if before:
        q += " AND started_at < ?"
        args.append(before)
    q += " ORDER BY started_at DESC LIMIT ?"
    args.append(max(1, min(int(limit), 200)))
    rows = conn.execute(q, args).fetchall()
    return [PracticeSession.from_dict(json.loads(r["payload"])) for r in rows]


def iter_sessions_oldest_first(conn: sqlite3.Connection, user_id: int):
    """Replay order for rebuilds."""
    cur = conn.execute(
        "SELECT payload FROM sessions WHERE user_id = ? ORDER BY started_at ASC, id ASC",
        (user_id,),
    )
    for row in cur:
        yield PracticeSession.from_dict(json.loads(row["payload"]))


# ---------------------------------------------------------------------------
# Skill state + history (projections)
# ---------------------------------------------------------------------------


def get_skill_state(conn: sqlite3.Connection, user_id: int) -> dict[str, SkillEstimate]:
    rows = conn.execute(
        "SELECT payload FROM skill_state WHERE user_id = ?", (user_id,)
    ).fetchall()
    out: dict[str, SkillEstimate] = {}
    for r in rows:
        est = SkillEstimate.from_dict(json.loads(r["payload"]))
        out[est.skill_id] = est
    return out


def put_skill_estimate(conn: sqlite3.Connection, user_id: int, est: SkillEstimate) -> None:
    conn.execute(
        "INSERT INTO skill_state (user_id, skill_id, payload, updated_at)"
        " VALUES (?, ?, ?, ?)"
        " ON CONFLICT (user_id, skill_id) DO UPDATE SET payload = excluded.payload,"
        " updated_at = excluded.updated_at",
        (user_id, est.skill_id, json.dumps(est.to_dict()), now_iso()),
    )


def append_skill_history(
    conn: sqlite3.Connection,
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
        "INSERT INTO skill_history"
        " (user_id, skill_id, observed_at, level, confidence, session_id, obs_value, weight, source)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (user_id, est.skill_id, est.last_observed_at or now_iso(),
         est.level, est.confidence, session_id, obs_value, weight, source),
    )


def skill_history(
    conn: sqlite3.Connection, user_id: int, since: str | None = None
) -> dict[str, list[dict]]:
    """skill_id -> [{"at","level","confidence","obs_value","weight","source"}] oldest first."""
    q = ("SELECT skill_id, observed_at, level, confidence, obs_value, weight, source"
         " FROM skill_history WHERE user_id = ?")
    args: list = [user_id]
    if since:
        q += " AND observed_at >= ?"
        args.append(since)
    q += " ORDER BY observed_at ASC"
    out: dict[str, list[dict]] = {}
    for r in conn.execute(q, args):
        out.setdefault(r["skill_id"], []).append(
            {"at": r["observed_at"], "level": r["level"], "confidence": r["confidence"],
             "obs_value": r["obs_value"], "weight": r["weight"], "source": r["source"]}
        )
    return out


def recent_skill_points(
    conn: sqlite3.Connection, user_id: int, skill_id: str, limit: int = 80
) -> list[tuple[str, float]]:
    """The most recent (observed_at, level) points for one skill, oldest first —
    the input to a learning-velocity (trend) fit. The cap is generous because a
    heavy-sampling practicer can log many points per day; trend_per_week then
    clips to a trailing time window."""
    rows = conn.execute(
        "SELECT observed_at, level FROM skill_history"
        " WHERE user_id = ? AND skill_id = ? AND level IS NOT NULL"
        " ORDER BY observed_at DESC LIMIT ?",
        (user_id, skill_id, max(2, min(int(limit), 500))),
    ).fetchall()
    return [(r["observed_at"], r["level"]) for r in reversed(rows)]


# ---------------------------------------------------------------------------
# Meta (learning profile + stats), snapshots
# ---------------------------------------------------------------------------


def get_meta(conn: sqlite3.Connection, user_id: int) -> tuple[LearningProfile, PerformanceStatistics]:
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
    conn: sqlite3.Connection,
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
    conn: sqlite3.Connection, user_id: int, hyps: list[LearningHypothesis]
) -> None:
    """The behavior engine recomputes the full set each time (see interfaces),
    so persistence is a wholesale swap — no per-row merge semantics to get wrong."""
    conn.execute("DELETE FROM hypotheses WHERE user_id = ?", (user_id,))
    conn.executemany(
        "INSERT INTO hypotheses (user_id, id, payload, updated_at) VALUES (?, ?, ?, ?)",
        [(user_id, h.id, json.dumps(h.to_dict()), h.updated_at or now_iso()) for h in hyps],
    )


def list_hypotheses(conn: sqlite3.Connection, user_id: int) -> list[LearningHypothesis]:
    rows = conn.execute(
        "SELECT payload FROM hypotheses WHERE user_id = ? ORDER BY id", (user_id,)
    ).fetchall()
    return [LearningHypothesis.from_dict(json.loads(r["payload"])) for r in rows]


def record_assignment(
    conn: sqlite3.Connection, user_id: int, day: str, experiment: str, arm: str
) -> None:
    """Journal an experiment-arm assignment. First write per (user, day,
    experiment) wins — re-requesting a plan the same day can't flip the arm."""
    conn.execute(
        "INSERT OR IGNORE INTO assignments (user_id, day, experiment, arm, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (user_id, day, experiment, arm, now_iso()),
    )


def list_assignments(conn: sqlite3.Connection, user_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT day, experiment, arm FROM assignments WHERE user_id = ? ORDER BY day",
        (user_id,),
    ).fetchall()
    return [{"day": r["day"], "experiment": r["experiment"], "arm": r["arm"]} for r in rows]


def insert_snapshot(conn: sqlite3.Connection, user_id: int, snap: ProgressSnapshot) -> None:
    conn.execute(
        "INSERT INTO progress_snapshots (id, user_id, taken_at, payload) VALUES (?, ?, ?, ?)",
        (snap.id, user_id, snap.taken_at, json.dumps(snap.to_dict())),
    )


def latest_snapshot_day(conn: sqlite3.Connection, user_id: int) -> str | None:
    row = conn.execute(
        "SELECT taken_at FROM progress_snapshots WHERE user_id = ?"
        " ORDER BY taken_at DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    return row["taken_at"][:10] if row else None


def list_snapshots(conn: sqlite3.Connection, user_id: int, limit: int = 60) -> list[ProgressSnapshot]:
    rows = conn.execute(
        "SELECT payload FROM progress_snapshots WHERE user_id = ?"
        " ORDER BY taken_at DESC LIMIT ?",
        (user_id, max(1, min(int(limit), 366))),
    ).fetchall()
    return [ProgressSnapshot.from_dict(json.loads(r["payload"])) for r in rows]


# ---------------------------------------------------------------------------
# Goals, teacher notes, recommendations
# ---------------------------------------------------------------------------


def put_goal(conn: sqlite3.Connection, user_id: int, goal: Goal) -> None:
    conn.execute(
        "INSERT INTO goals (id, user_id, status, payload, updated_at) VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT (id) DO UPDATE SET status = excluded.status,"
        " payload = excluded.payload, updated_at = excluded.updated_at",
        (goal.id, user_id, goal.status, json.dumps(goal.to_dict()), now_iso()),
    )


def get_goal(conn: sqlite3.Connection, user_id: int, goal_id: str) -> Goal | None:
    row = conn.execute(
        "SELECT payload FROM goals WHERE id = ? AND user_id = ?", (goal_id, user_id)
    ).fetchone()
    return Goal.from_dict(json.loads(row["payload"])) if row else None


def list_goals(conn: sqlite3.Connection, user_id: int, status: str | None = None) -> list[Goal]:
    q, args = "SELECT payload FROM goals WHERE user_id = ?", [user_id]
    if status:
        q += " AND status = ?"
        args.append(status)
    q += " ORDER BY updated_at DESC"
    return [Goal.from_dict(json.loads(r["payload"])) for r in conn.execute(q, args)]


def insert_teacher_note(conn: sqlite3.Connection, user_id: int, note: TeacherNote) -> None:
    conn.execute(
        "INSERT INTO teacher_notes (id, user_id, created_at, payload) VALUES (?, ?, ?, ?)",
        (note.id, user_id, note.created_at, json.dumps(note.to_dict())),
    )


def list_teacher_notes(conn: sqlite3.Connection, user_id: int, limit: int = 50) -> list[TeacherNote]:
    rows = conn.execute(
        "SELECT payload FROM teacher_notes WHERE user_id = ?"
        " ORDER BY created_at DESC LIMIT ?",
        (user_id, max(1, min(int(limit), 200))),
    ).fetchall()
    return [TeacherNote.from_dict(json.loads(r["payload"])) for r in rows]


def put_recommendation(conn: sqlite3.Connection, user_id: int, rec: Recommendation) -> None:
    conn.execute(
        "INSERT INTO recommendations (id, user_id, status, created_at, payload)"
        " VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT (id) DO UPDATE SET status = excluded.status, payload = excluded.payload",
        (rec.id, user_id, rec.status, rec.created_at, json.dumps(rec.to_dict())),
    )


def get_recommendation(conn: sqlite3.Connection, user_id: int, rec_id: str) -> Recommendation | None:
    row = conn.execute(
        "SELECT payload FROM recommendations WHERE id = ? AND user_id = ?", (rec_id, user_id)
    ).fetchone()
    return Recommendation.from_dict(json.loads(row["payload"])) if row else None


def list_recommendations(
    conn: sqlite3.Connection, user_id: int, status: str | None = "open", limit: int = 50
) -> list[Recommendation]:
    q, args = "SELECT payload FROM recommendations WHERE user_id = ?", [user_id]
    if status:
        q += " AND status = ?"
        args.append(status)
    q += " ORDER BY created_at DESC LIMIT ?"
    args.append(max(1, min(int(limit), 200)))
    return [Recommendation.from_dict(json.loads(r["payload"])) for r in conn.execute(q, args)]


# ---------------------------------------------------------------------------
# Rebuild + privacy
# ---------------------------------------------------------------------------


def clear_projections(conn: sqlite3.Connection, user_id: int) -> None:
    """Drop everything derivable from the session log (keeps sessions, goals,
    notes, and the learning profile — those are not projections)."""
    conn.execute("DELETE FROM skill_state WHERE user_id = ?", (user_id,))
    conn.execute("DELETE FROM skill_history WHERE user_id = ?", (user_id,))
    conn.execute("DELETE FROM progress_snapshots WHERE user_id = ?", (user_id,))
    conn.execute("DELETE FROM hypotheses WHERE user_id = ?", (user_id,))
    learning, _ = get_meta(conn, user_id)
    put_meta(conn, user_id, learning=learning, stats=PerformanceStatistics())
    # Engine-minted recommendations are re-derived on replay; user-set statuses
    # ("done"/"dismissed") are kept so a rebuild never resurrects dismissed advice.
    conn.execute("DELETE FROM recommendations WHERE user_id = ? AND status = 'open'", (user_id,))


def delete_user_data(conn: sqlite3.Connection, user_id: int) -> None:
    """Full erase for account deletion / privacy requests."""
    for table in ("sessions", "skill_state", "skill_history", "progress_snapshots",
                  "hypotheses", "assignments", "student_meta", "goals", "teacher_notes",
                  "recommendations"):
        conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))  # noqa: S608
