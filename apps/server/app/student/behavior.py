"""BaselineBehaviorAnalyzer — pre-registered hypothesis templates, honest math.

Turns the raw session log (including Studio timelines the client captures
passively) into ``LearningHypothesis`` beliefs like "focus tends to fade after
~35 minutes" or "repertoire scores better on days that start with scales".

Design rules, in order of importance:

- **Pre-registered templates only.** Each hypothesis below is a fixed question
  with a fixed test and a minimum-evidence bar. No open-ended mining: with a
  few dozen sessions per student, searching many candidate patterns guarantees
  false discoveries (multiple comparisons); a handful of fixed questions does not.
- **Quiet beats wrong.** Below the evidence bar a template emits nothing. The
  model would rather say nothing than dress a guess in a percentage.
- **Association, not causation.** Observational practice data is confounded
  (days a student warms up may be days they're fresher). Statements are worded
  accordingly; upgrading to quasi-experiments is a future engine's job.
- **Deterministic recompute.** ``analyze`` is a pure function of the log, so a
  rebuild reproduces the same beliefs — same event-sourcing payoff as skills.

Confidence is ``1 - exp(-n/k)`` in the evidence count (like skill estimates),
scaled down by inconsistency, and capped at 0.9 — behavioral inferences from
one student's observational data never deserve more.
"""

from __future__ import annotations

import hashlib
import math
import statistics
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, timezone

from .interfaces import BehaviorAnalyzer
from .model import (
    AnalysisRecord,
    LearningHypothesis,
    PracticeSession,
    StudentModel,
    now_iso,
)
from .skills import get_skill

ENGINE = "behavior-baseline@1"

# Sources that carry graded takes (a per-take session with analyses).
_GRADED_SOURCES = {"karaoke", "practice", "scales"}
# A break only counts toward the focus window if real playing preceded it.
_MIN_ACTIVE_BEFORE_BREAK_MS = 5 * 60_000
_CONF_CAP = 0.9

# Evidence bar for the n-of-1 experiment: this many outcome-days per arm before
# the template may speak. Exported so the API can report honest progress.
EXPERIMENT_MIN_DAYS_PER_ARM = 4

# PRODUCT/PEDAGOGY KNOB — how many *enrolled* days per arm before an experiment
# retires and the next one in EXPERIMENTS starts. Enrolled days (the ledger) are
# not outcome days (days with a clean graded take), so this bar sits well above
# EXPERIMENT_MIN_DAYS_PER_ARM to leave room for days the student didn't record.
#
# 30 per arm is deliberately slow. Arms split ~50/50, so retirement takes ~60
# enrolled days ≈ 12 weeks at 5 practice days a week — i.e. **1-2 experiments
# per student per year**. That is the honest cadence for a randomized n-of-1
# with this much per-day noise, and the reason EXPERIMENTS is a short queue and
# not a catalogue: nobody gets a rich "coaching philosophy profile" in a term.
EXPERIMENT_ENROLLED_DAYS_PER_ARM = 30

# Feedback loop: a recommendation class needs this many completions before its
# effect is reported, and the outcome is the target skill's change over this
# many days after each completion.
_REC_EFFECT_MIN_COMPLETIONS = 3
_REC_EFFECT_WINDOW_DAYS = 7.0


def _level_asof(points: list[tuple[str, float]], at: str) -> float | None:
    """Skill level as of ``at`` — the last point at or before it."""
    prior = [lv for t, lv in points if t <= at]
    return prior[-1] if prior else None


def _stamp(ts: str) -> datetime | None:
    """An AWARE UTC datetime, or None if the string isn't a readable stamp.

    Aware, because a naive one is the trap here: a stored "2026-06-01T10:00:00"
    parses cleanly and only fails later, on subtraction, with a TypeError that a
    ValueError guard walks straight past — so one legacy row would take out every
    hypothesis refresh for that account. Same coercion as baseline._as_utc."""
    try:
        parsed = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except (ValueError, TypeError, AttributeError):
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


def _level_after(points: list[tuple[str, float]], at: str, window_days: float) -> float | None:
    """Skill level ``window_days`` after ``at`` — the first point at/after that,
    but only if it falls inside a sane horizon (twice the window), so a much
    later observation isn't mistaken for the post-intervention level."""
    start = _stamp(at)
    if start is None:
        return None
    for t, lv in points:
        dt = _stamp(t)
        if dt is None:
            continue
        days = (dt - start).total_seconds() / 86_400.0
        if window_days <= days <= 2.0 * window_days + 1.0:
            return lv
    return None

# Pre-registered intervention -> outcome pairs: (tool-name substring, graded
# summary key, human label). v1 is observational — days the student happened
# to use the tool vs days they didn't; the causal upgrade is the planner
# deliberately alternating these (n-of-1 trials). A fixed list on purpose:
# adding a pair is a code-review decision, never a runtime search.
_INTERVENTION_PAIRS = (
    ("metronome", "rhythm", "Rhythm"),
    ("tuner", "pitch", "Intonation"),
    ("drone", "pitch", "Intonation"),  # activates when a drone tool ships
)

@dataclass(frozen=True)
class Experiment:
    """One pre-registered n-of-1 trial: what is manipulated (the plan segment
    injected on "with" days), what is measured (a graded-summary key), and how
    to say both in plain words.

    The measured outcome must be a **transfer** outcome, not the manipulated
    activity itself. Grading the intervention would be circular — of course a
    slow drill scores well on rhythm. Every experiment here injects an ungraded
    segment and reads the day's ordinary graded takes.
    """

    id: str
    outcome: str                          # graded-summary key measured per day
    outcome_label: str                    # human label for that key
    question: str                         # "whether X improves your Y" — student-facing
    arm_label: str                        # "assigned tuner-warm-up days"
    segment_activity: str
    segment_title: str
    segment_minutes: int
    segment_why: str
    segment_ref: str = ""
    segment_skills: tuple[str, ...] = ()
    # Where the segment goes in the plan: "lead" (before the warm-up) or "mid"
    # (between the exercises and the repertoire). A break only tests anything
    # if it actually interrupts playing.
    segment_position: str = "lead"


# The experiment queue. Exactly ONE runs at a time — parallel experiments
# confound each other and split statistical power — but the queue means the
# student's profile keeps growing after the first trial retires instead of
# repeating one question forever. ``active_experiment`` picks today's from the
# journaled ledger; an experiment retires at EXPERIMENT_ENROLLED_DAYS_PER_ARM
# and the next one starts. Given that cadence this list is a year or two of
# questions, so adding to it is a pedagogy decision, never a runtime search.
#
# For each: the planner assigns the arm per (user, day) — see ``assignment_arm``
# — records it in the assignments ledger, and this engine compares outcomes BY
# ASSIGNMENT (intent-to-treat): analyzing by what the student actually did would
# reintroduce the self-selection this exists to remove. Both arms are legitimate
# practice (equipoise) and the plan segment says it is an experiment.
EXPERIMENTS: tuple[Experiment, ...] = (
    Experiment(
        id="tuner_warmup",
        outcome="pitch",
        outcome_label="Intonation",
        question="whether tuner warm-ups improve your intonation",
        arm_label="assigned tuner-warm-up days",
        segment_activity="warmup",
        segment_title="Tuner warm-up (experiment)",
        segment_minutes=3,
        segment_why=("Tentacle is testing whether tuner warm-ups improve YOUR intonation. "
                     "Today is a with-tuner day; some days deliberately aren't — that "
                     "contrast is what makes the answer trustworthy. Skip freely."),
        segment_ref="tool:tuner",
        segment_skills=("intonation",),
    ),
    # The causal upgrade of the `focus_window` / `fatigue_curve` habit beliefs.
    # Those are observational and can only ever say "associated": short sessions
    # cluster on busy days, and busy days score worse for reasons that have
    # nothing to do with session length, so the naive reading ("practises best
    # in short sessions") is backwards. Randomly assigning the break is the only
    # way to actually answer it. The break costs playing minutes on purpose —
    # the question is whether you still come out ahead, so that cost is part of
    # the intervention, not a flaw in it.
    Experiment(
        id="planned_break",
        outcome="overall",
        outcome_label="Overall score",
        question="whether a planned mid-session break keeps your playing sharper",
        arm_label="assigned break days",
        segment_activity="break",
        segment_title="Planned break (experiment)",
        segment_minutes=4,
        segment_why=("Tentacle is testing whether a planned break partway through keeps "
                     "YOUR playing sharper — it costs a few playing minutes, so the "
                     "question is whether you still come out ahead. Some days deliberately "
                     "have no break; that contrast is what makes the answer trustworthy."),
        segment_skills=(),
        segment_position="mid",
    ),
)


def assignment_arm(user_id: int, day: str, experiment_id: str) -> str:
    """Deterministic pseudo-random arm for (user, day, experiment): reproducible
    (rebuild-safe, testable), effectively random across days, and uncorrelated
    with weekday — unlike date-parity alternation."""
    digest = hashlib.sha256(f"{user_id}:{day}:{experiment_id}".encode()).digest()
    return "with" if digest[0] % 2 == 0 else "without"


def active_experiment(assignments: list[dict], day: str) -> Experiment | None:
    """Which experiment ``day`` belongs to, derived only from the journaled
    ledger — never from request input, so a client cannot pick its own trial.

    Two guarantees, in this order:

    1. **A day never changes experiment.** If the ledger already has an entry
       for ``day``, that experiment stays today's, even if it retires mid-day.
       Otherwise re-requesting a plan after the 60th enrolment could enroll the
       same day in two trials at once.
    2. **Strictly sequential.** Otherwise the first experiment in the queue
       whose *both* arms are still short of EXPERIMENT_ENROLLED_DAYS_PER_ARM.
       ``None`` once the queue is exhausted — no experiment segment, and the
       API says so, which beats inventing a question to look busy.
    """
    todays = {a.get("experiment") for a in assignments if a.get("day") == day}
    for exp in EXPERIMENTS:
        if exp.id in todays:
            return exp
    for exp in EXPERIMENTS:
        enrolled = Counter(a.get("arm") for a in assignments if a.get("experiment") == exp.id)
        if min(enrolled["with"], enrolled["without"]) < EXPERIMENT_ENROLLED_DAYS_PER_ARM:
            return exp
    return None


def experiment_by_id(experiment_id: str) -> Experiment | None:
    return next((e for e in EXPERIMENTS if e.id == experiment_id), None)


def _conf(n: int, k: float = 8.0) -> float:
    """Evidence-count confidence, same shape as skill estimates."""
    return min(_CONF_CAP, 1.0 - math.exp(-n / k))


def _day(iso: str) -> str:
    """The calendar day of a stored timestamp, or "" when it isn't one — same
    contract as baseline._day, and for the same reason: the cadence span below
    parses this, so an unreadable stamp has to drop out rather than raise.
    Every caller feeds it ``PracticeSession.day_key`` — the day on the student's
    own clock when the client sent one — because "days practised a week" and
    "what the day started with" are about the student's days, and one evening
    in Los Angeles is two UTC days."""
    day = (iso or "")[:10]
    try:
        date.fromisoformat(day)
    except ValueError:
        return ""
    return day


def _overall(session: PracticeSession) -> float | None:
    """Best headline score of a graded session's clean takes, else None."""
    scores = []
    for rec in session.analyses:
        if (rec.payload or {}).get("warnings"):
            continue  # flagged takes don't count as evidence anywhere
        val = (rec.summary or {}).get("overall")
        if isinstance(val, (int, float)):
            scores.append(float(val))
    return max(scores) if scores else None


def _timeline(session: PracticeSession) -> list[dict]:
    events = (session.metadata or {}).get("timeline")
    return [e for e in events if isinstance(e, dict)] if isinstance(events, list) else []


# The summary keys any template below ever reads — derived from the same two
# tables the templates read them from, so adding an intervention pair or an
# experiment keeps `behavior_view` honest without a second edit.
_VIEW_SUMMARY_KEYS = frozenset(
    {"overall"} | {key for _, key, _ in _INTERVENTION_PAIRS} | {e.outcome for e in EXPERIMENTS}
)
# Ceilings on the two free-form lists the view keeps. Both are far past anything
# a real client sends (a studio session opens a handful of tools; a 5-minute
# bucket every active minute is hours of playing) and exist only so a session
# crafted to be mostly `tools` or mostly buckets can't defeat the trim.
_VIEW_MAX_TOOLS = 32
_VIEW_MAX_BUCKETS = 256


def _analysis_view(rec: AnalysisRecord) -> AnalysisRecord:
    payload = rec.payload if isinstance(rec.payload, dict) else {}
    trimmed: dict = {}
    if payload.get("warnings"):
        trimmed["warnings"] = True  # only its truthiness is ever tested
    intonation = payload.get("intonation")
    buckets = intonation.get("by_minute") if isinstance(intonation, dict) else None
    if isinstance(buckets, list):
        # Three numbers a bucket, because that is all _fatigue_curve reads: a
        # non-numeric field is dropped here exactly as the template drops it.
        trimmed["intonation"] = {"by_minute": [
            {k: v for k in ("m", "n", "mean_abs_cents")
             if isinstance(v := b.get(k), (int, float))}
            for b in buckets[:_VIEW_MAX_BUCKETS] if isinstance(b, dict)
        ]}
    summary = rec.summary if isinstance(rec.summary, dict) else {}
    return AnalysisRecord(
        id=rec.id, kind=rec.kind, created_at=rec.created_at,
        summary={k: v for k, v in summary.items() if k in _VIEW_SUMMARY_KEYS},
        payload=trimmed,
    )


def behavior_view(session: PracticeSession) -> PracticeSession:
    """A copy of ``session`` holding only what the templates above read.

    ``analyze`` is a wholesale recompute over the WHOLE log and runs on every
    ingest, so the caller has to hold every session at once — and a stored
    session is up to MAX_SESSION_BYTES (api.py) of free-form ``payload``,
    ``piece`` and session summary that nothing here looks at. Trimming to the
    reading list bounds that per session instead of narrowing the history: the
    experiment template scores trials that retired terms ago and the cadence
    template measures the whole span, so a recency window would quietly rewrite
    a long-standing student's profile. Same beliefs, a fraction of the bytes."""
    metadata = session.metadata if isinstance(session.metadata, dict) else {}
    kept: dict = {}
    tools = metadata.get("tools")
    if isinstance(tools, list):
        # Names only, as both tool templates already require — otherwise the
        # "tools" list is just another place to park an unbounded object.
        kept["tools"] = [t for t in tools[:_VIEW_MAX_TOOLS] if isinstance(t, str)]
    # Only the FIRST break_start ever says anything about focus (_focus_window).
    first_break = next((e for e in _timeline(session) if e.get("kind") == "break_start"), None)
    if first_break is not None:
        active = first_break.get("active_ms")
        event = {"kind": "break_start"}
        if isinstance(active, (int, float)):
            event["active_ms"] = active
        kept["timeline"] = [event]
    # ``local_day`` is on the reading list: every day-keyed template goes
    # through ``day_key``, which falls back to the stamp's UTC day when the
    # field is blank — so a view built without it silently put the whole
    # recompute back on UTC days while the streak, folded from the stored
    # session, counted the student's. Same session, two calendars.
    return PracticeSession(
        id=session.id, user_id=session.user_id, started_at=session.started_at,
        duration_minutes=session.duration_minutes, local_day=session.local_day,
        source=session.source,
        metadata=kept, analyses=[_analysis_view(a) for a in session.analyses],
        schema_version=session.schema_version,
    )


class BaselineBehaviorAnalyzer(BehaviorAnalyzer):
    name = ENGINE

    def analyze(
        self,
        model: StudentModel,
        sessions: list[PracticeSession],
        assignments: list[dict] | None = None,
        completed_recs: list | None = None,
        skill_history: dict | None = None,
    ) -> list[LearningHypothesis]:
        out: list[LearningHypothesis] = []
        for template in (
            self._practice_cadence,
            self._focus_window,
            self._warmup_style,
            self._warmup_outcome,
            self._tool_affinity,
            self._fatigue_curve,
        ):
            hyp = template(sessions)
            if hyp is not None:
                out.append(hyp)
        out.extend(self._intervention_outcomes(sessions))
        out.extend(self._experiment_outcomes(sessions, assignments or []))
        out.extend(self._recommendation_effects(completed_recs or [], skill_history or {}))
        out.extend(self._persistent_weaknesses(model))
        stamp = now_iso()
        for h in out:
            h.engine = ENGINE
            h.updated_at = stamp
        return out

    # -- habits ----------------------------------------------------------------

    @staticmethod
    def _practice_cadence(sessions: list[PracticeSession]) -> LearningHypothesis | None:
        """How often, and how long per day, this student actually practices."""
        days = sorted({d for s in sessions if (d := _day(s.day_key()))})
        if len(days) < 3:
            return None
        span = (date.fromisoformat(days[-1]) - date.fromisoformat(days[0])).days + 1
        if span < 7:
            return None  # under a week of history, cadence is not a pattern yet
        per_week = round(7.0 * len(days) / span, 1)
        minutes_by_day: dict[str, float] = {}
        for s in sessions:
            if s.duration_minutes:
                d = _day(s.day_key())
                minutes_by_day[d] = minutes_by_day.get(d, 0.0) + s.duration_minutes
        median_min = round(statistics.median(minutes_by_day.values())) if minutes_by_day else None
        statement = f"Practices about {per_week:g} days a week"
        if median_min:
            statement += f", typically ~{median_min} min on a practice day"
        return LearningHypothesis(
            id="practice_cadence", kind="habit", statement=statement,
            confidence=round(_conf(len(days), 6.0) * min(1.0, span / 14.0), 2),
            evidence=len(days),
            extras={"days_per_week": per_week, "median_minutes": median_min,
                    "active_days": len(days), "span_days": span},
        )

    @staticmethod
    def _focus_window(sessions: list[PracticeSession]) -> LearningHypothesis | None:
        """Active minutes before the first real break, from Studio timelines."""
        firsts: list[float] = []
        for s in sessions:
            if s.source != "studio":
                continue
            for ev in _timeline(s):
                if ev.get("kind") == "break_start":
                    active = ev.get("active_ms")
                    if isinstance(active, (int, float)) and active >= _MIN_ACTIVE_BEFORE_BREAK_MS:
                        firsts.append(active / 60_000.0)
                    break  # only the first break says anything about focus
        if len(firsts) < 3:
            return None
        med = statistics.median(firsts)
        # Tight cluster -> believable window; huge spread -> just noise.
        if len(firsts) >= 4:
            q = statistics.quantiles(firsts, n=4)
            spread = q[2] - q[0]
        else:
            spread = statistics.pstdev(firsts)
        tightness = max(0.0, 1.0 - spread / max(med, 1.0))
        if tightness <= 0.0:
            return None
        return LearningHypothesis(
            id="focus_window", kind="habit",
            statement=(f"Focus tends to fade after about {round(med)} minutes of playing — "
                       "a planned break around then may help"),
            confidence=round(_conf(len(firsts), 5.0) * tightness, 2),
            evidence=len(firsts),
            extras={"median_minutes": round(med, 1), "spread_minutes": round(spread, 1),
                    "sessions_with_breaks": len(firsts)},
        )

    @staticmethod
    def _first_graded_by_day(sessions: list[PracticeSession]) -> dict[str, PracticeSession]:
        first: dict[str, PracticeSession] = {}
        for s in sessions:  # sessions arrive oldest-first
            if s.source in _GRADED_SOURCES and s.started_at:
                first.setdefault(_day(s.day_key()), s)
        return first

    def _warmup_style(self, sessions: list[PracticeSession]) -> LearningHypothesis | None:
        """Does the day's playing start with scales, or dive into repertoire?"""
        first = self._first_graded_by_day(sessions)
        if len(first) < 5:
            return None
        scales_days = sum(1 for s in first.values() if s.source == "scales")
        share = scales_days / len(first)
        if share >= 0.6:
            statement = f"Usually starts with scales before repertoire ({scales_days} of {len(first)} days)"
        elif share <= 0.25:
            statement = (f"Usually dives straight into repertoire without a scales warm-up "
                         f"({len(first) - scales_days} of {len(first)} days)")
        else:
            return None  # mixed habits — nothing worth asserting
        return LearningHypothesis(
            id="warmup_style", kind="habit", statement=statement,
            confidence=round(max(share, 1.0 - share) * _conf(len(first), 8.0), 2),
            evidence=len(first),
            extras={"scales_first_days": scales_days, "graded_days": len(first),
                    "share": round(share, 2)},
        )

    # -- learning --------------------------------------------------------------

    def _warmup_outcome(self, sessions: list[PracticeSession]) -> LearningHypothesis | None:
        """Do repertoire takes go better on days that started with scales?
        Association only — worded as such."""
        by_day: dict[str, list[PracticeSession]] = {}
        for s in sessions:
            if s.source in _GRADED_SOURCES and s.started_at:
                by_day.setdefault(_day(s.day_key()), []).append(s)

        warm_scores: list[float] = []
        cold_scores: list[float] = []
        for day_sessions in by_day.values():
            rep = [s for s in day_sessions if s.source != "scales"]
            if not rep:
                continue
            outcomes = [o for o in (_overall(s) for s in rep) if o is not None]
            if not outcomes:
                continue
            first_rep_at = min(s.started_at for s in rep)
            warmed = any(s.source == "scales" and s.started_at < first_rep_at
                         for s in day_sessions)
            (warm_scores if warmed else cold_scores).append(statistics.fmean(outcomes))

        if len(warm_scores) < 4 or len(cold_scores) < 4:
            return None
        delta = statistics.fmean(warm_scores) - statistics.fmean(cold_scores)
        if abs(delta) < 2.0:
            return None  # too small to be worth a belief
        pooled = statistics.pstdev(warm_scores + cold_scores) or 5.0
        effect = min(1.0, abs(delta) / pooled)
        direction = ("seem to go better" if delta > 0 else "don't seem to go better")
        return LearningHypothesis(
            id="warmup_outcome", kind="learning",
            statement=(f"Repertoire takes {direction} on days that start with scales "
                       f"({delta:+.0f} points on average; association, not proof)"),
            confidence=round(_conf(min(len(warm_scores), len(cold_scores)), 6.0) * effect, 2),
            evidence=len(warm_scores) + len(cold_scores),
            extras={"delta": round(delta, 1), "warm_days": len(warm_scores),
                    "cold_days": len(cold_scores),
                    "warm_mean": round(statistics.fmean(warm_scores), 1),
                    "cold_mean": round(statistics.fmean(cold_scores), 1)},
        )

    @staticmethod
    def _tool_affinity(sessions: list[PracticeSession]) -> LearningHypothesis | None:
        """Which practice aid this student actually reaches for in Studio."""
        studio = [s for s in sessions if s.source == "studio"]
        if len(studio) < 5:
            return None
        counts: Counter[str] = Counter()
        for s in studio:
            tools = (s.metadata or {}).get("tools")
            if isinstance(tools, list):
                counts.update(t for t in tools if isinstance(t, str) and t)
        if not counts:
            return None
        tool, used = counts.most_common(1)[0]
        share = used / len(studio)
        if share < 0.5:
            return None
        return LearningHypothesis(
            id="tool_affinity", kind="habit",
            statement=f"Leans on the {tool} — opened in {used} of {len(studio)} studio sessions",
            confidence=round(share * _conf(len(studio), 8.0), 2),
            evidence=len(studio),
            extras={"tool": tool, "used_sessions": used, "studio_sessions": len(studio),
                    "share": round(share, 2)},
        )

    @staticmethod
    def _fatigue_curve(sessions: list[PracticeSession]) -> LearningHypothesis | None:
        """Does intonation degrade as the session wears on? From the passive
        Studio listener's by-minute buckets (``m`` = active-minute bucket start,
        5-minute buckets): pool early (first 15 active minutes) vs late (30+)
        across sessions. Only degradation is asserted — 'you get better as you
        warm up' is already the warm-up templates' job."""
        early = [0.0, 0.0]  # weighted cents sum, sample count
        late = [0.0, 0.0]
        contributing = 0
        for s in sessions:
            if s.source != "studio":
                continue
            counted = False
            for rec in s.analyses:
                if rec.kind != "studio_observation":
                    continue
                buckets = ((rec.payload or {}).get("intonation") or {}).get("by_minute")
                for b in buckets if isinstance(buckets, list) else []:
                    if not isinstance(b, dict):
                        continue
                    m, n, mac = b.get("m"), b.get("n"), b.get("mean_abs_cents")
                    if not all(isinstance(v, (int, float)) for v in (m, n, mac)) or n <= 0:
                        continue
                    target = early if m < 15 else late if m >= 30 else None
                    if target is not None:
                        target[0] += float(mac) * float(n)
                        target[1] += float(n)
                        counted = True
            if counted:
                contributing += 1
        if early[1] < 2000 or late[1] < 2000 or contributing < 3:
            return None  # thousands of judged notes per phase, or say nothing
        drift = late[0] / late[1] - early[0] / early[1]
        if drift < 3.0:
            return None
        return LearningHypothesis(
            id="fatigue_curve", kind="habit",
            statement=(f"Intonation drifts about {drift:.0f} cents wider after 30+ minutes "
                       "of playing — a break before then may keep quality up"),
            confidence=round(_conf(contributing, 5.0) * min(1.0, drift / 8.0), 2),
            evidence=contributing,
            extras={"drift_cents": round(drift, 1),
                    "early_mean_cents": round(early[0] / early[1], 1),
                    "late_mean_cents": round(late[0] / late[1], 1),
                    "early_samples": int(early[1]), "late_samples": int(late[1])},
        )

    @staticmethod
    def _daily_outcomes(
        sessions: list[PracticeSession], keys: set[str]
    ) -> dict[str, dict[str, float]]:
        """key -> day -> mean of that graded summary value across the day's
        clean takes. The shared outcome measure for interventions/experiments."""
        scores: dict[str, dict[str, list[float]]] = {k: {} for k in keys}
        for s in sessions:
            if s.source not in _GRADED_SOURCES:
                continue
            d = _day(s.day_key())
            for rec in s.analyses:
                if (rec.payload or {}).get("warnings"):
                    continue
                for key in keys:
                    val = (rec.summary or {}).get(key)
                    if isinstance(val, (int, float)):
                        scores[key].setdefault(d, []).append(float(val))
        return {k: {d: statistics.fmean(v) for d, v in per.items()}
                for k, per in scores.items()}

    def _intervention_outcomes(
        self, sessions: list[PracticeSession]
    ) -> list[LearningHypothesis]:
        """The pre-registered pairs: does using a practice aid on a day go with
        better graded outcomes that day? Observational v1 (see _INTERVENTION_PAIRS);
        the wording stays 'associated' until the planner runs real alternation."""
        # Days on which each tool was opened (from studio session metadata).
        tool_days: dict[str, set[str]] = {}
        for s in sessions:
            if s.source != "studio":
                continue
            tools = (s.metadata or {}).get("tools")
            if not isinstance(tools, list):
                continue
            for t in tools:
                if isinstance(t, str) and t:
                    tool_days.setdefault(t.lower(), set()).add(_day(s.day_key()))

        outcomes = self._daily_outcomes(sessions, {key for _, key, _ in _INTERVENTION_PAIRS})

        out: list[LearningHypothesis] = []
        for tool_sub, key, label in _INTERVENTION_PAIRS:
            used_days = {d for tool, days in tool_days.items() if tool_sub in tool for d in days}
            daily = outcomes[key]
            with_tool = [v for d, v in daily.items() if d in used_days]
            without = [v for d, v in daily.items() if d not in used_days]
            if len(with_tool) < 4 or len(without) < 4:
                continue
            delta = statistics.fmean(with_tool) - statistics.fmean(without)
            if abs(delta) < 2.0:
                continue
            pooled = statistics.pstdev(with_tool + without) or 5.0
            effect = min(1.0, abs(delta) / pooled)
            direction = "higher" if delta > 0 else "lower"
            out.append(LearningHypothesis(
                id=f"intervention:{tool_sub}->{key}", kind="learning",
                statement=(f"{label} runs {delta:+.0f} points on days with {tool_sub} "
                           f"practice ({direction} on {len(with_tool)} of "
                           f"{len(with_tool) + len(without)} days; observed association — "
                           "planned experiments would firm this up)"),
                confidence=round(_conf(min(len(with_tool), len(without)), 6.0) * effect, 2),
                evidence=len(with_tool) + len(without),
                extras={"tool": tool_sub, "outcome": key, "delta": round(delta, 1),
                        "days_with": len(with_tool), "days_without": len(without),
                        "mean_with": round(statistics.fmean(with_tool), 1),
                        "mean_without": round(statistics.fmean(without), 1)},
            ))
        return out

    def _experiment_outcomes(
        self, sessions: list[PracticeSession], assignments: list[dict]
    ) -> list[LearningHypothesis]:
        """The n-of-1 experiments: outcomes compared BY ASSIGNED ARM (intent-to-
        treat), not by what the student did — non-compliance dilutes the effect
        but cannot bias it. This is the one template allowed causal wording.

        Every experiment the ledger has entries for is scored, not just the
        running one: a trial that retired last term still earned its conclusion,
        and dropping it would silently rewrite the profile. This is not the
        interim peeking the design forbids — each still has to clear its own
        evidence bar, and nothing is reported day by day while it runs."""
        if not assignments:
            return []
        daily_all = self._daily_outcomes(sessions, {e.outcome for e in EXPERIMENTS})
        out: list[LearningHypothesis] = []
        for exp in EXPERIMENTS:
            daily = daily_all[exp.outcome]
            arms: dict[str, list[float]] = {"with": [], "without": []}
            for a in assignments:
                if a.get("experiment") != exp.id:
                    continue
                val = daily.get(a.get("day"))
                if val is not None and a.get("arm") in arms:
                    arms[a["arm"]].append(val)
            n_w, n_o = len(arms["with"]), len(arms["without"])
            if n_w < EXPERIMENT_MIN_DAYS_PER_ARM or n_o < EXPERIMENT_MIN_DAYS_PER_ARM:
                continue
            delta = statistics.fmean(arms["with"]) - statistics.fmean(arms["without"])
            if abs(delta) < 2.0:
                continue  # no detectable effect yet; keep collecting
            pooled = statistics.pstdev(arms["with"] + arms["without"]) or 5.0
            effect = min(1.0, abs(delta) / pooled)
            out.append(LearningHypothesis(
                id=f"experiment:{exp.id}", kind="learning",
                statement=(f"{exp.outcome_label} ran {delta:+.0f} points on "
                           f"{exp.arm_label} vs control days ({n_w}+{n_o} days). "
                           "Tentacle assigned the days, so this is your own n-of-1 "
                           "experiment — evidence, not just association"),
                confidence=round(_conf(min(n_w, n_o), 5.0) * effect, 2),
                evidence=n_w + n_o,
                extras={"experiment": exp.id, "outcome": exp.outcome,
                        "delta": round(delta, 1), "days_with": n_w, "days_without": n_o,
                        "mean_with": round(statistics.fmean(arms["with"]), 1),
                        "mean_without": round(statistics.fmean(arms["without"]), 1)},
            ))
        return out

    @staticmethod
    def _recommendation_effects(
        completed_recs: list, skill_history: dict
    ) -> list[LearningHypothesis]:
        """The closed feedback loop: for each recommendation CLASS (catalog ref)
        the student has completed enough times, did the target skill rise in the
        week after completion? Descriptive tier — the student CHOSE to complete
        these, so this is association ('preceded'), never proof; the causal tier
        is the planner-assigned experiment. Class-level (not per-instance) so a
        handful of completions clears the bar without multiple-comparison noise."""
        by_ref: dict[str, list] = {}
        for rec in completed_recs:
            if getattr(rec, "completed_at", "") and rec.target_skills:
                by_ref.setdefault(rec.ref, []).append(rec)

        out: list[LearningHypothesis] = []
        for ref, recs in by_ref.items():
            if len(recs) < _REC_EFFECT_MIN_COMPLETIONS:
                continue
            skill = recs[0].target_skills[0]
            pts = [(p["at"], p["level"]) for p in skill_history.get(skill, [])
                   if p.get("level") is not None]
            if len(pts) < 5:
                continue
            deltas: list[float] = []
            for rec in recs:
                before = _level_asof(pts, rec.completed_at)
                after = _level_after(pts, rec.completed_at, _REC_EFFECT_WINDOW_DAYS)
                if before is not None and after is not None:
                    deltas.append(after - before)
            if len(deltas) < _REC_EFFECT_MIN_COMPLETIONS:
                continue
            mean_delta = statistics.fmean(deltas)
            if abs(mean_delta) < 2.0:
                continue
            title = recs[0].title
            skill_label = get_skill(skill).name if get_skill(skill) else skill
            verb = "preceded" if mean_delta > 0 else "did not precede"
            out.append(LearningHypothesis(
                id=f"rec_effect:{ref}", kind="learning",
                statement=(f"Completing “{title}” has {verb} {skill_label.lower()} gains "
                           f"({mean_delta:+.0f} over the following week, across {len(deltas)} "
                           "times; you chose to do it, so association not proof)"),
                confidence=round(_conf(len(deltas), 4.0) * min(1.0, abs(mean_delta) / 8.0), 2),
                evidence=len(deltas),
                extras={"ref": ref, "skill": skill, "mean_delta": round(mean_delta, 1),
                        "completions": len(deltas), "helpful": mean_delta > 0},
            ))
        return out

    # -- technique (bridges skills into beliefs) --------------------------------

    @staticmethod
    def _persistent_weaknesses(model: StudentModel) -> list[LearningHypothesis]:
        """Weak skills that stay weak despite real evidence — the 'which
        weaknesses are becoming persistent' answer, from existing estimates."""
        out: list[LearningHypothesis] = []
        for est in model.technical.skills.values():
            if (est.level is None or est.observations < 8 or est.confidence < 0.6
                    or est.level >= 60 or (est.trend or 0.0) > 0.5):
                continue
            skill_def = get_skill(est.skill_id)
            label = skill_def.name if skill_def else est.skill_id
            out.append(LearningHypothesis(
                id=f"persistent_weakness:{est.skill_id}", kind="technique",
                statement=(f"{label} has stayed low ({est.level:.0f}) across "
                           f"{est.observations} observations — likely needs targeted work, "
                           "not just more repetition"),
                confidence=round(min(_CONF_CAP, est.confidence), 2),
                evidence=est.observations,
                extras={"skill_id": est.skill_id, "level": est.level,
                        "trend": est.trend, "consistency": est.consistency},
            ))
        return out
