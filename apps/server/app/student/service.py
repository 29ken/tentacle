"""StudentModelService — the one place engines and storage meet.

Engines are pure (see interfaces.py); the service owns the sequence and the
transaction. Ingest flow:

    store raw session (event log)          <- source of truth, never lossy
    updater.update(model, session)         <- measurement
    apply delta: skill_state + history + stats
    daily progress snapshot (first session of the day)
    diagnosis -> recommendations           <- advice, persisted with rationale
    write back derived session summary

``rebuild`` replays the whole event log through the current engine set — the
payoff of event sourcing: upgrade the updater, rebuild, and every historical
estimate reflects the better algorithm.

Engine sets are chosen by name (``TENTACLE_STUDENT_ENGINES``, default
"baseline"); registering a new set is the only code change a smarter stack
needs.
"""

from __future__ import annotations

import logging
import time
import os
from dataclasses import dataclass, field, replace
from typing import Callable

from .. import db_pg
from . import store
from .baseline import (
    BaselineDiagnosisEngine,
    BaselinePracticePlanner,
    BaselineProgressAnalyzer,
    BaselineRecommendationEngine,
    BaselineUpdater,
    CatalogExerciseGenerator,
    trend_per_week,
)
from .behavior import (
    BaselineBehaviorAnalyzer,
    active_experiment,
    assignment_arm,
    behavior_view,
)
from .interfaces import (
    BehaviorAnalyzer,
    Diagnosis,
    DiagnosisEngine,
    ExerciseGenerator,
    ExerciseSpec,
    GeneratedExercise,
    PlanConstraints,
    PracticePlan,
    PracticePlanner,
    ProgressAnalyzer,
    ProgressReport,
    RecommendationEngine,
    StudentModelUpdater,
)
from .model import (
    AnalysisRecord,
    Goal,
    LearningProfile,
    PracticeSession,
    ProgressSnapshot,
    Recommendation,
    StudentEvent,
    StudentModel,
    TeacherNote,
    TechnicalProfile,
    new_id,
    now_iso,
)


@dataclass
class EngineSet:
    """One coherent stack of engines. Mix freely — each slot swaps alone."""

    updater: StudentModelUpdater
    diagnosis: DiagnosisEngine
    recommendation: RecommendationEngine
    planner: PracticePlanner
    exercise: ExerciseGenerator
    progress: ProgressAnalyzer
    behavior: BehaviorAnalyzer


ENGINE_SETS: dict[str, Callable[[], EngineSet]] = {}  # name -> zero-arg factory


def register_engine_set(name: str, factory: Callable[[], EngineSet]) -> None:
    ENGINE_SETS[name] = factory


register_engine_set(
    "baseline",
    lambda: EngineSet(
        updater=BaselineUpdater(),
        diagnosis=BaselineDiagnosisEngine(),
        recommendation=BaselineRecommendationEngine(),
        planner=BaselinePracticePlanner(),
        exercise=CatalogExerciseGenerator(),
        progress=BaselineProgressAnalyzer(),
        behavior=BaselineBehaviorAnalyzer(),
    ),
)


def build_engine_set(name: str | None = None) -> EngineSet:
    chosen = name or os.environ.get("TENTACLE_STUDENT_ENGINES", "baseline")
    factory = ENGINE_SETS.get(chosen)
    if factory is None:
        raise ValueError(f"unknown student engine set: {chosen!r} (have {sorted(ENGINE_SETS)})")
    return factory()


@dataclass
class IngestResult:
    session: PracticeSession
    updated_skills: list[str] = field(default_factory=list)
    new_recommendations: list[Recommendation] = field(default_factory=list)
    diagnosis: Diagnosis | None = None


def _library_difficulty(uid: str) -> float | None:
    """The library's 0-100 algorithmic difficulty for a score uid (the sidecar
    ``score_difficulty`` table — see library/difficulty.py), or None. Client
    ``piece.key`` for a library piece IS the catalog uid ("{source}:{ext_id}",
    user imports "user:{ext_id}"); builtins/own uploads simply miss. Best-effort
    by contract: no library.db, an unknown uid, or any lookup failure must never
    break ingest."""
    if not uid:
        return None
    try:
        from ..library import catalog, difficulty  # local: library.db is optional

        row = difficulty.get(catalog.reader(), uid)
    except Exception:
        return None
    val = (row or {}).get("difficulty")
    if isinstance(val, (int, float)) and not isinstance(val, bool) and 0.0 <= float(val) <= 100.0:
        return float(val)
    return None


def resolve_piece_difficulty(session: PracticeSession) -> PracticeSession:
    """The session the updater should fold: ``piece.difficulty`` filled from the
    library's algorithmic grade, so the difficulty adjustment actually fires (no
    client flow sends a difficulty today). The library value wins over a
    client-sent one — it is the same recalibratable grade the library shows.

    Returns a shallow copy when it resolves; the stored session keeps exactly
    what the client sent, so a rebuild after a difficulty recalibration folds
    with the CURRENT grades instead of values baked in at ingest time."""
    piece = session.piece if isinstance(session.piece, dict) else {}
    resolved = _library_difficulty(str(piece.get("key") or ""))
    if resolved is None:
        return session
    return replace(session, piece={**piece, "difficulty": resolved})


# A whole-log recompute slower than this is logged as a WARNING rather than INFO.
# Two seconds is roughly where a 0.5 vCPU task starts feeling it under concurrent
# ingests; the number is a tripwire, not a limit — nothing is refused.
RECOMPUTE_WARN_MS = 2000.0


class StudentModelService:
    def __init__(self, conn: db_pg.Conn, engines: EngineSet | None = None):
        self.conn = conn
        self.engines = engines or build_engine_set()

    # -- reads --------------------------------------------------------------

    def get_model(self, user_id: int, *, snapshots: int = 30) -> StudentModel:
        learning, stats = store.get_meta(self.conn, user_id)
        return StudentModel(
            user_id=user_id,
            technical=TechnicalProfile(skills=store.get_skill_state(self.conn, user_id)),
            learning=learning,
            stats=stats,
            hypotheses=store.list_hypotheses(self.conn, user_id),
            goals=store.list_goals(self.conn, user_id, status="active"),
            events=store.list_events(self.conn, user_id, status="active"),
            teacher_notes=store.list_teacher_notes(self.conn, user_id),
            recommendations=store.list_recommendations(self.conn, user_id, status="open"),
            progress=store.list_snapshots(self.conn, user_id, limit=snapshots),
            updated_at=stats.updated_at or "",
        )

    def sessions(self, user_id: int, limit: int = 20, before: str | None = None) -> list[PracticeSession]:
        return store.list_sessions(self.conn, user_id, limit=limit, before=before)

    def probe_sessions(self, user_id: int) -> list[PracticeSession]:
        """The diagnostic-probe sessions, from the whole log — see store."""
        return store.probe_tagged_sessions(self.conn, user_id)

    def diagnose(self, user_id: int) -> Diagnosis:
        model = self.get_model(user_id)
        recent = store.list_sessions(self.conn, user_id, limit=10)
        return self.engines.diagnosis.diagnose(model, recent)

    def plan(self, user_id: int, constraints: PlanConstraints) -> PracticePlan:
        model = self.get_model(user_id)
        day = now_iso()[:10]
        # Which n-of-1 trial is enrolling comes from the ledger, read BEFORE
        # today's arm is written — so a day already enrolled keeps its
        # experiment and the queue can never advance mid-day (see
        # behavior.active_experiment). None once the queue is exhausted.
        exp = active_experiment(store.list_assignments(self.conn, user_id), day)
        plan = self.engines.planner.plan(model, model.recommendations, constraints,
                                         experiment=exp)
        # Journal today's experiment arm — BOTH arms (control days are half the
        # experiment). First write of the day fixes it; re-requests can't flip it.
        if exp is not None:
            store.record_assignment(
                self.conn, user_id, day, exp.id, assignment_arm(user_id, day, exp.id),
            )
        self.conn.commit()
        return plan

    def generate_exercise(self, user_id: int, spec: ExerciseSpec) -> GeneratedExercise:
        return self.engines.exercise.generate(self.get_model(user_id), spec)

    def progress(self, user_id: int, window_days: int = 30) -> ProgressReport:
        model = self.get_model(user_id)
        since = None
        if window_days > 0:
            # Fixed-width ISO dates compare lexicographically; a date-only prefix
            # is a valid lower bound for the full timestamps in skill_history.
            from datetime import datetime, timedelta, timezone

            since = (datetime.now(timezone.utc) - timedelta(days=window_days)).strftime("%Y-%m-%d")
        history = store.skill_history(self.conn, user_id, since=since)
        return self.engines.progress.analyze(model, history, window_days)

    # -- ingest (the main write path) ----------------------------------------

    def ingest_session(
        self,
        user_id: int,
        *,
        started_at: str | None = None,
        ended_at: str | None = None,
        duration_minutes: float | None = None,
        local_day: str | None = None,
        tz: str | None = None,
        source: str = "practice",
        piece: dict | None = None,
        metadata: dict | None = None,
        analyses: list[dict] | None = None,
    ) -> IngestResult:
        session = PracticeSession(
            id=new_id("ses"),
            user_id=user_id,
            started_at=started_at or now_iso(),
            ended_at=ended_at,
            duration_minutes=duration_minutes,
            local_day=local_day or "",
            tz=tz or "",
            source=source or "practice",
            piece=piece or {},
            metadata=metadata or {},
            analyses=[self._analysis_record(a) for a in (analyses or [])],
        )
        store.insert_session(self.conn, session)
        # Commit the RAW SESSION on its own, before any engine runs on it.
        #
        # The session log is the append-only source of truth; the skill estimates
        # are a projection that `rebuild` can re-derive from it at any time. Folding
        # them in the same transaction inverted that: one engine exception — a
        # non-numeric field from an older client, a bug in a new extractor — took
        # the practice record down with the projection, because the request
        # dependency rolls back on the way out. The student's take was gone, and a
        # rebuild could not bring it back, since the row it would rebuild from was
        # never committed. Losing the derived half is recoverable; losing the log
        # is not.
        self.conn.commit()
        try:
            # Serialize the fold PER USER. Everything below is read-modify-write in
            # Python — get_model, compute the EWMA, then an unconditional
            # `ON CONFLICT DO UPDATE SET payload = excluded.payload` with no version
            # column — so two ingests that overlap both read the same estimates and
            # the second silently overwrites the first. That is not hypothetical
            # traffic: finishing a graded take and leaving Studio fire two posts
            # within the same second, and the account permanently loses one take's
            # minutes and one take's worth of evidence.
            self._lock_projections(user_id)
            already = self._folded_meanwhile(session)
            if already is not None:
                # The raw session was committed above BEFORE the lock, so a rebuild
                # that held the lock at that moment may have swept it up in its
                # own replay (its walk sees every committed row) and folded it,
                # rebuilt model and all. Folding it again here would count the
                # take twice — two history points, two sessions in the stats — so
                # hand back what the replay derived and write nothing.
                self.conn.rollback()
                return already
            result = self._apply(session, snapshot=True)
            self._refresh_hypotheses(user_id)
        except Exception:  # noqa: BLE001 - the session is already safely stored
            self.conn.rollback()
            logging.getLogger("tentacle").exception(
                "student engines failed on session %s for user %s — the session is "
                "stored; its projections will be re-derived on the next rebuild",
                session.id, user_id,
            )
            return IngestResult(session=session)
        self.conn.commit()
        return result

    def _lock_projections(self, user_id: int) -> None:
        """Take this user's projection lock for the rest of the transaction.

        Every writer of the projections takes it — ingest, rebuild, and the
        hypothesis refresh a recommendation status change provokes — because each
        of them is a read-modify-write over the same rows, and the refresh in
        particular is a DELETE of the whole hypothesis set followed by INSERTs on
        fixed ids. Two of those interleaving under READ COMMITTED end in a unique
        violation for whichever commits second: for an ingest that meant the
        whole fold rolled back — minutes, streak day, skill evidence — behind a
        201, and for a rebuild it meant a live take re-folded stale estimates over
        the freshly rebuilt ones.

        An xact lock rather than a version column: it needs no schema change and
        is released by the commit (or the rollback) either way. The key is
        namespaced so it cannot collide with another subsystem's lock.
        """
        self.conn.execute("SELECT pg_advisory_xact_lock(hashtext(?))", (f"student:{user_id}",))

    def _folded_meanwhile(self, session: PracticeSession) -> IngestResult | None:
        """What a rebuild that held the lock derived from this session, if one did.

        Called under the lock, after the raw session was committed without it.
        ``summary`` is service-derived only — the API never lets a client set it,
        and ``_apply`` always writes one — so a stored copy that carries one has
        been folded, and by someone other than this ingest."""
        stored = store.get_session(self.conn, session.user_id, session.id)
        if stored is None or not stored.summary:
            return None
        minted = [store.get_recommendation(self.conn, session.user_id, rec_id)
                  for rec_id in stored.recommendation_ids]
        return IngestResult(
            session=stored,
            updated_skills=sorted(stored.summary.get("updated_skills") or []),
            new_recommendations=[r for r in minted if r is not None],
        )

    def _analysis_record(self, raw: dict) -> AnalysisRecord:
        payload = raw.get("payload") or {}
        summary = raw.get("summary") or {}
        if not summary and payload:
            summary = {
                k: payload.get(src)
                for k, src in (("overall", "overall_score"), ("pitch", "pitch_score"),
                               ("rhythm", "rhythm_score"))
                if isinstance(payload.get(src), (int, float))
            }
        return AnalysisRecord(
            id=new_id("ana"),
            kind=raw.get("kind") or "performance_report",
            created_at=now_iso(),
            summary=summary,
            payload=payload,
            engine_version=str(raw.get("engine_version") or ""),
        )

    def _apply(self, session: PracticeSession, *, snapshot: bool) -> IngestResult:
        """Fold one session into the projections. Shared by ingest and rebuild."""
        model = self.get_model(session.user_id, snapshots=0)
        # The updater sees the piece difficulty resolved from the library grade;
        # `session` itself stays exactly as the client sent it (see resolver).
        update = self.engines.updater.update(model, resolve_piece_difficulty(session))

        for est in update.skill_estimates.values():
            # Journal the raw observation first so the trend fit below sees this
            # session's point; then set learning velocity from the history.
            store.append_skill_history(self.conn, session.user_id, est, session.id,
                                       update.observations.get(est.skill_id))
            points = store.recent_skill_points(self.conn, session.user_id, est.skill_id)
            est.trend = trend_per_week(points)
            store.put_skill_estimate(self.conn, session.user_id, est)
            model.technical.skills[est.skill_id] = est
        if update.stats is not None:
            store.put_meta(self.conn, session.user_id, stats=update.stats)
            model.stats = update.stats

        # One snapshot per day, on the student's day: the stamp's UTC day put
        # a 16:00 and a 17:30 session in Los Angeles on two days and two
        # snapshots, and a Seoul student's Monday morning on UTC's Sunday.
        if snapshot and store.latest_snapshot_day(self.conn, session.user_id) != session.day_key():
            store.insert_snapshot(self.conn, session.user_id, ProgressSnapshot(
                id=new_id("snap"),
                taken_at=session.started_at,
                day=session.day_key(),
                skills={sid: e.level for sid, e in model.technical.skills.items()},
                stats={"sessions": model.stats.sessions_count,
                       "minutes": model.stats.total_minutes},
            ))

        diagnosis = self.engines.diagnosis.diagnose(model, [session])
        # Closed recommendations are NOT on the model (open only) — hand them to
        # the engine so a ref the student dismissed or just completed is not
        # re-minted while its cool-down runs (baseline._cooling_refs).
        recently_closed = (
            store.list_recommendations(self.conn, session.user_id, status="done", limit=50)
            + store.list_recommendations(self.conn, session.user_id, status="dismissed", limit=50)
        )
        new_recs: list[Recommendation] = []
        for rec in self.engines.recommendation.recommend(
                model, diagnosis, recently_closed=recently_closed):
            minted = replace(rec, id=new_id("rec"), created_at=now_iso())
            store.put_recommendation(self.conn, session.user_id, minted)
            new_recs.append(minted)

        session.summary = {
            "updated_skills": sorted(update.skill_estimates),
            "engine": update.engine,
            "notes": update.notes,
        }
        session.recommendation_ids = [r.id for r in new_recs]
        store.update_session(self.conn, session)

        return IngestResult(
            session=session,
            updated_skills=sorted(update.skill_estimates),
            new_recommendations=new_recs,
            diagnosis=diagnosis,
        )

    # -- rebuild (the event-sourcing payoff) ---------------------------------

    def rebuild(self, user_id: int) -> int:
        """Clear projections and replay the session log through the current
        engine set. Returns the number of sessions replayed.

        The whole replay is one transaction under the projection lock, so a
        take that lands mid-replay waits for the rebuilt model rather than
        folding into the one being torn down (see _lock_projections). A long
        log makes that wait long — the student's post is fire-and-forget on
        the client, so what it costs is a pooled connection for the duration —
        which is the price of the replay being atomic: anything less and the
        model a concurrent read sees is half old lineage, half new."""
        self._lock_projections(user_id)
        store.clear_projections(self.conn, user_id)
        count = 0
        for session in store.iter_sessions_oldest_first(self.conn, user_id):
            session.recommendation_ids = []
            self._apply(session, snapshot=True)
            count += 1
        self._refresh_hypotheses(user_id)
        self.conn.commit()
        return count

    def _refresh_hypotheses(self, user_id: int) -> None:
        """Recompute behavioral beliefs from the full log (see BehaviorAnalyzer:
        a wholesale recompute, not a fold). O(sessions) per ingest — fine at
        one-student-one-device scale; a smarter engine can cache when it isn't.

        The log is walked a page at a time and each session is kept only as its
        ``behavior_view``: the raw records run to MAX_SESSION_BYTES apiece and
        this runs on ingest, rebuild AND a recommendation status change, so
        holding a whole account's log in full is what took the task down. Sessions
        per account are capped too (api.MAX_SESSIONS_PER_USER), which is what
        bounds the count this list can reach.

        ``skill_history`` is read WHOLE here on purpose, unlike the HTTP read of
        the same table (store.skill_history's ``limit``): the analyzer uses it to
        judge whether an intervention preceded improvement, so narrowing it to a
        recent window changes what it is able to conclude, not just what it costs.
        Bounding this read is a pedagogy call, not a performance one.

        Timed, and said out loud. The cost grows with the log and nothing else here
        bounds it (Ken's ruling, audit b3#59: leave the recompute, watch it), so every
        run logs how many sessions it walked and how long it took, and one that
        crosses RECOMPUTE_WARN_MS is a warning — the signal to make this incremental,
        arriving before the account that needs it does rather than after."""
        t0 = time.perf_counter()
        sessions = [behavior_view(s)
                    for s in store.iter_sessions_oldest_first(self.conn, user_id)]
        model = self.get_model(user_id, snapshots=0)
        assignments = store.list_assignments(self.conn, user_id)
        # The feedback loop: completed recommendations + the skill time series
        # let the analyzer judge whether an intervention preceded improvement.
        completed = store.list_recommendations(self.conn, user_id, status="done", limit=200)
        history = store.skill_history(self.conn, user_id)
        store.replace_hypotheses(
            self.conn, user_id,
            self.engines.behavior.analyze(model, sessions, assignments,
                                          completed_recs=completed, skill_history=history),
        )
        ms = (time.perf_counter() - t0) * 1000.0
        log = logging.getLogger("tentacle")
        log.log(
            logging.WARNING if ms >= RECOMPUTE_WARN_MS else logging.INFO,
            "student behavior recompute: user=%s sessions=%d history=%d %.0fms%s",
            user_id, len(sessions), len(history), ms,
            " — over budget; time to make this incremental" if ms >= RECOMPUTE_WARN_MS else "",
        )

    # -- documents ------------------------------------------------------------

    def set_learning_profile(self, user_id: int, profile: LearningProfile) -> None:
        store.put_meta(self.conn, user_id, learning=profile)
        self.conn.commit()

    def add_goal(self, user_id: int, goal: Goal) -> Goal:
        goal.id = goal.id or new_id("goal")
        goal.created_at = goal.created_at or now_iso()
        goal.updated_at = now_iso()
        store.put_goal(self.conn, user_id, goal)
        self.conn.commit()
        return goal

    def add_event(self, user_id: int, event: StudentEvent) -> StudentEvent:
        event.id = event.id or new_id("event")
        event.created_at = event.created_at or now_iso()
        event.updated_at = now_iso()
        store.put_event(self.conn, user_id, event)
        self.conn.commit()
        return event

    def update_event_status(self, user_id: int, event_id: str, status: str) -> StudentEvent | None:
        event = store.get_event(self.conn, user_id, event_id)
        if event is None:
            return None
        event.status = status
        event.updated_at = now_iso()
        store.put_event(self.conn, user_id, event)
        self.conn.commit()
        return event

    def update_goal_status(self, user_id: int, goal_id: str, status: str) -> Goal | None:
        goal = store.get_goal(self.conn, user_id, goal_id)
        if goal is None:
            return None
        goal.status = status
        goal.updated_at = now_iso()
        store.put_goal(self.conn, user_id, goal)
        self.conn.commit()
        return goal

    def add_teacher_note(self, user_id: int, note: TeacherNote) -> TeacherNote:
        note.id = note.id or new_id("note")
        note.created_at = note.created_at or now_iso()
        store.insert_teacher_note(self.conn, user_id, note)
        self.conn.commit()
        return note

    def set_recommendation_status(
        self, user_id: int, rec_id: str, status: str
    ) -> Recommendation | None:
        rec = store.get_recommendation(self.conn, user_id, rec_id)
        if rec is None:
            return None
        if rec.status == status:
            # Already there: nothing the hypothesis refresh reads has changed, so
            # don't pay for one. That refresh is a walk of the account's whole
            # session log, and this route is the cheapest way to provoke it — a
            # double tap, a retry after a dropped response, or a loop re-sending
            # the status a card already has would otherwise each cost a full walk.
            # It also stops a re-send extending the cool-down clock below, which a
            # repeat of the same status is not a reason to do.
            return rec
        rec.status = status
        # Stamp the completion clock the feedback loop measures from (first time only).
        if status == "done" and not rec.completed_at:
            rec.completed_at = now_iso()
        # The cool-down clock: every transition out of "open" refreshes it, so a
        # reopened-then-redismissed ref cools from the LATEST close.
        if status in ("done", "dismissed"):
            rec.closed_at = now_iso()
        store.put_recommendation(self.conn, user_id, rec)
        # The status is committed on its own, before the refresh, so an engine
        # failure in the recompute cannot undo the tap that caused it.
        self.conn.commit()
        # A completion changes the evidence for rec-effect hypotheses. The refresh
        # is the same DELETE-and-INSERT of the hypothesis set an ingest ends with,
        # so it runs under the same lock — unserialised, a take finishing as the
        # card is tapped lost its whole fold (see _lock_projections).
        self._lock_projections(user_id)
        self._refresh_hypotheses(user_id)
        self.conn.commit()
        return rec

    def delete_all_data(self, user_id: int) -> None:
        store.delete_user_data(self.conn, user_id)
        self.conn.commit()
