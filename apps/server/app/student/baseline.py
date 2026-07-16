"""Baseline (rule-based) implementations of every engine interface.

These are deliberately simple, transparent, and honest about uncertainty —
placeholders that make the architecture run end-to-end, not intelligence.
Each is registered under the "baseline" engine set in ``service.py`` and can
be replaced independently (probabilistic updater + baseline planner is fine).

What the baseline does:

- Updater: extracts per-skill observations from PerformanceReport payloads
  (pitch/rhythm scores, chord-note grades, steadiness/vibrato/dynamics) and
  folds them into estimates with an EWMA. No inference, no transfer.
- Diagnosis: flags well-evidenced weak skills; cause hypotheses come from a
  tiny seed map and are only offered when the suspected cause is itself weak,
  with confidence capped low — heuristic, and labeled as such.
- Recommendation/Generator: select from a small static exercise catalog.
- Planner: proportional time split — warmup, targeted exercises, repertoire.
- Progress: least-squares trend per skill over the snapshot window.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, replace
from datetime import datetime
from statistics import pstdev

from .behavior import ACTIVE_EXPERIMENT, assignment_arm
from .model import (
    Goal,
    PerformanceStatistics,
    PracticeSession,
    Recommendation,
    SkillEstimate,
    StudentModel,
    now_iso,
)
from .interfaces import (
    CauseHypothesis,
    Diagnosis,
    DiagnosisEngine,
    ExerciseGenerator,
    ExerciseSpec,
    Finding,
    GeneratedExercise,
    ModelUpdate,
    PlanConstraints,
    PlanSegment,
    PracticePlan,
    PracticePlanner,
    ProgressAnalyzer,
    ProgressReport,
    RecommendationEngine,
    SkillTrend,
    StudentModelUpdater,
)
from .skills import RELATION_WEIGHT, get_skill

_V = "@0.1"
_RECENT_MAX = 10          # ring-buffer size on SkillEstimate.recent_observations
_GRADE_POINTS = {"green": 100.0, "yellow": 60.0, "red": 20.0, "missing": 0.0}
# A played note within this many cents of its target is the RIGHT note; beyond it,
# a wrong note. 80 (not 100): a one-semitone wrong note folds to EXACTLY ±100.0c,
# so a boundary at 100 makes catching the most common wrong note depend on sub-cent
# detector precision — 80 leaves clear margin on both sides (real intonation errors
# on a right note stay well under 60c, where pitch credit already hits zero).
# Separates note accuracy (right note) from intonation (how in-tune the right note).
_WRONG_NOTE_CENTS = 80.0
# Octave-invariant grading folds raw errors near an octave to small residuals, so a
# note ~11.5 semitones off reads as octave_off=±1 with a ~50c residual and would
# sneak past the threshold above. A CLEAN octave slip (small residual) stays
# correct by design; a flagged octave that is ALSO badly off within the octave is
# a wrong note.
_OCTAVE_WRONG_CENTS = 35.0


def _note_correct(n: dict) -> bool:
    """Right pitch class for one expected note (see the two constants above)."""
    if n.get("grade") == "missing":
        return False
    cents = n.get("cents_off")
    if not isinstance(cents, (int, float)):
        return False
    if abs(float(cents)) >= _WRONG_NOTE_CENTS:
        return False
    if int(n.get("octave_off") or 0) != 0 and abs(float(cents)) > _OCTAVE_WRONG_CENTS:
        return False
    return True


# Alignment integrity (validated on real recordings, 2026-07-13): when the
# score-to-audio grid fails, per-note pitch targets are garbage and note counts
# lie. Two failure signatures, both observed live: (a) a SLIP — the player adds
# or drops one note (e.g. plays the top of a scale once instead of twice) and
# every later window grades a neighbour's note, reading as a RUN of consecutive
# huge cents errors; (b) TEMPO COLLAPSE — pulse-free playing makes the fitted
# tempo land far from the marked one while most notes read "wrong". Honest wrong
# notes scatter; four-in-a-row is near-certainly the grid, so we censor rather
# than ingest (a false observation poisons the EWMA; a censored one just waits
# for the next take).
_SUSPECT_RUN = 4
_TEMPO_MISFIT = 0.25          # |fitted-marked|/marked beyond this ...
_WRONG_FLOOD = 0.4            # ... plus this fraction of "wrong" notes = collapse


def _alignment_ok(report: dict, acc_rows: list[dict]) -> bool:
    """False when the take's per-note pitch targets can't be trusted."""
    run = 0
    for n in acc_rows:
        c = n.get("cents_off")
        if isinstance(c, (int, float)) and abs(float(c)) >= _WRONG_NOTE_CENTS:
            run += 1
            if run >= _SUSPECT_RUN:
                return False
        else:
            run = 0
    intended, fitted = report.get("score_bpm"), report.get("tempo_bpm")
    if (isinstance(intended, (int, float)) and isinstance(fitted, (int, float))
            and intended > 0 and acc_rows):
        dev = abs(float(fitted) - float(intended)) / float(intended)
        wrong = sum(1 for n in acc_rows if not _note_correct(n))
        if dev > _TEMPO_MISFIT and wrong / len(acc_rows) >= _WRONG_FLOOD:
            return False
    return True


def _clamp(x: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, x))


# Piece-difficulty adjustment. Without it a flawless Twinkle and a flawless concerto
# move a skill estimate identically (the audit's #1 defect). A graded take's value is
# shifted by how hard the piece is — playing a hard piece well is stronger evidence of
# skill than playing an easy one well, and struggling on a hard piece is more
# forgivable than struggling on an easy one. Deliberately a BOUNDED nudge, not a full
# ability/IRT model, so the number stays interpretable as "how well you play, adjusted
# for difficulty". DIFF_REF is "par" difficulty (no shift); DIFF_BONUS is the total
# swing across the difficulty range (so +/- DIFF_BONUS/2 at the extremes). Both are
# tunable knobs, like library difficulty's GRADE_BOUNDARIES. Degrades to a no-op when a
# take carries no piece difficulty (scales, generated exercises, older clients).
DIFF_REF = 50.0
DIFF_BONUS = 30.0


def _difficulty_adjust(value: float, difficulty: float) -> float:
    """Shift a 0-100 take value by a 0-100 piece difficulty (± up to DIFF_BONUS/2)."""
    return _clamp(value + DIFF_BONUS * (difficulty - DIFF_REF) / 100.0)


def _piece_difficulty(session: PracticeSession) -> float | None:
    """The 0-100 difficulty of the piece a take was on, when the client supplied it
    (``session.piece['difficulty']``); None otherwise (no adjustment applied)."""
    d = (getattr(session, "piece", None) or {}).get("difficulty")
    if isinstance(d, (int, float)) and not isinstance(d, bool) and 0.0 <= float(d) <= 100.0:
        return float(d)
    return None


def _day(iso: str) -> str:
    return (iso or "")[:10]


_TREND_WINDOW_DAYS = 56.0  # velocity reflects the last ~8 weeks, not all time


def trend_per_week(points: list[tuple[str, float]]) -> float | None:
    """Learning velocity: least-squares slope of level over time, in
    level-points per week, over a trailing window (see _TREND_WINDOW_DAYS) of
    timestamped (iso, level) points oldest first.

    Windowed by time, not point count, so a heavy-sampling day can't collapse
    the span. Returns None when there is too little to claim a trend — under 3
    points or under a week of span. Least squares (not last-minus-first) so one
    noisy take doesn't masquerade as a trend."""
    try:
        parsed = [(_parse_iso(p[0]), float(p[1])) for p in points if p[1] is not None]
    except ValueError:
        return None
    if len(parsed) < 3:
        return None
    # Keep only the trailing window, measured back from the most recent point.
    last = parsed[-1][0]
    parsed = [(t, lv) for t, lv in parsed
              if (last - t).total_seconds() / 86_400.0 <= _TREND_WINDOW_DAYS]
    if len(parsed) < 3:
        return None
    t0 = parsed[0][0]
    days = [(t - t0).total_seconds() / 86_400.0 for t, _ in parsed]
    span = days[-1] - days[0]
    if span < 7.0:
        return None
    levels = [lv for _, lv in parsed]
    n = len(days)
    mean_d = sum(days) / n
    mean_l = sum(levels) / n
    denom = sum((d - mean_d) ** 2 for d in days)
    if denom == 0:
        return None
    slope_per_day = sum((d - mean_d) * (lv - mean_l) for d, lv in zip(days, levels)) / denom
    return round(slope_per_day * 7.0, 2)


def _parse_iso(ts: str):
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


# ---------------------------------------------------------------------------
# Observation extraction — report JSON -> {skill_id: (value 0-100, weight)}
# ---------------------------------------------------------------------------


def extract_observations(session: PracticeSession) -> dict[str, tuple[float, float, str]]:
    """Read every analysis payload on the session and produce per-skill
    observations as (value 0-100, weight, source). ``source`` is the modality
    the evidence came from (``graded_take`` | ``passive_studio`` | future
    ``teacher`` / ``vision``) — kept so the reasoning chain stays inspectable.
    Defensive throughout: payloads are client-supplied JSON and older reports
    lack newer fields. Weight ~ amount of evidence (note count)."""

    obs: dict[str, list[tuple[float, float, str]]] = {}
    piece_difficulty = _piece_difficulty(session)

    def add(skill: str, value: float, weight: float, source: str) -> None:
        # Graded takes are difficulty-adjusted (a hard piece played well means more);
        # passive/teacher evidence isn't piece-scored, so it is left as-is.
        if source == "graded_take" and piece_difficulty is not None:
            value = _difficulty_adjust(value, piece_difficulty)
        obs.setdefault(skill, []).append((_clamp(value), max(weight, 0.1), source))

    for rec in session.analyses:
        if rec.kind == "studio_observation":
            # Passive Studio listening: on-device summaries of unscripted play.
            # We deliberately do NOT fold its intonation into any skill estimate.
            #
            # Reference-free passive audio can only score intonation as distance
            # from the nearest equal-tempered pitch, and on a violin that is not a
            # skill signal: expressive/just intonation, leading tones, shifts and
            # double stops all sit legitimately off ET and would read as "error",
            # biasing the estimate systematically pessimistic for exactly the
            # advanced players it should reward. Worse, with no score reference the
            # summary doesn't even know the intended pitch. Skill intonation comes
            # only from score-referenced graded takes (which know the target and
            # can be made temperament-aware).
            #
            # The record is still ingested and used where it IS valid — the
            # by-minute fatigue curve (behavior.py `_fatigue_curve`, which reads
            # `intonation.by_minute`). Nothing here folds into a skill EWMA.
            continue
        if rec.kind != "performance_report":
            continue
        report = rec.payload or {}
        notes = [n for n in (report.get("notes") or []) if isinstance(n, dict)]
        n_notes = float(len(notes)) or 1.0
        # Note accuracy grades single-note rows only: chord parents fold analyzer
        # abstentions to "missing" and mirror the worst voice, so on double-stop
        # pieces they'd import the abstention bias — chords are assessed (per heard
        # voice) under double_stops instead.
        acc_rows = [n for n in notes
                    if float(n.get("target_hz") or 0.0) > 0.0 and not n.get("chord_notes")]

        warnings = report.get("warnings") or []
        low_coverage_only = bool(warnings) and all("notes were detected" in str(w) for w in warnings)
        if warnings and not low_coverage_only:
            # Audio-quality problems (clipping, too quiet, empty…): the take's
            # numbers must not move any skill estimate — a garbage take folded
            # into an EWMA poisons weeks of history.
            continue
        if low_coverage_only:
            # Low coverage (<60% of notes detected) censors exactly the takes where
            # notes were missed — which is note accuracy's signal. Keep note accuracy
            # at reduced weight (could also be the wrong piece — hence the discount);
            # every other skill's numbers on such a take stay untrusted.
            if len(acc_rows) >= 4:
                correct = sum(1 for n in acc_rows if _note_correct(n))
                add("note_accuracy", 100.0 * correct / len(acc_rows),
                    len(acc_rows) / 2.0, "graded_take")
            continue

        aligned = _alignment_ok(report, acc_rows)

        # Intonation: how in-tune the CORRECTLY-PLAYED notes are. pitch_score
        # conflates wrong notes with out-of-tune notes — wrong notes are
        # note_accuracy's signal, and under a grid failure misgraded notes read
        # ~±200c and self-exclude here. Same cents→score ramp as passive
        # listening (100*(1-mac/60)) so the shared EWMA doesn't drift with the
        # evidence mix; weight = the notes actually measured.
        in_tune_rows = [n for n in acc_rows if _note_correct(n)]
        intonation: float | None = None
        if in_tune_rows:
            mac = sum(abs(float(n["cents_off"])) for n in in_tune_rows) / len(in_tune_rows)
            intonation = 100.0 * (1.0 - mac / 60.0)
            add("intonation", intonation, float(len(in_tune_rows)), "graded_take")

        # Note accuracy: did they play the RIGHT notes — distinct from intonation
        # (how in-tune the right notes were). Correct = played + right pitch class
        # (see _note_correct); missed and wrong-pitch notes count against. Clean
        # octave slips are NOT penalised (grading is octave-invariant), but a
        # flagged octave that is also badly off within the octave counts wrong.
        # Full weight — a direct per-note count — but only when the score-to-audio
        # alignment is trustworthy (see _alignment_ok).
        if acc_rows and aligned:
            correct = sum(1 for n in acc_rows if _note_correct(n))
            add("note_accuracy", 100.0 * correct / len(acc_rows),
                float(len(acc_rows)), "graded_take")

        rhythm = report.get("rhythm_score")
        if isinstance(rhythm, (int, float)):
            add("rhythm", float(rhythm), n_notes, "graded_take")

        # Tempo stability = consistency of the pulse, measured as the jitter
        # (spread) of per-note timing offsets around the grid. Distinct from
        # rhythm accuracy: a player can be inaccurate-but-even or accurate-but-
        # erratic. Derived from data already in the report; low weight, provisional
        # slope (0 ms jitter -> 100, 150 ms -> 0) pending calibration.
        timings = [float(x["timing_ms_off"]) for x in notes
                   if isinstance(x.get("timing_ms_off"), (int, float))]
        if len(timings) >= 4:
            jitter = pstdev(timings)
            stability = 100.0 - jitter * (100.0 / 150.0)
            # For scales the student set a target tempo, so also penalise playing
            # at the WRONG tempo — a uniform rush/drag the onset-fit hides from
            # rhythm_score. score_bpm = the marked tempo, tempo_bpm = what they held.
            if session.source == "scales":
                intended, fitted = report.get("score_bpm"), report.get("tempo_bpm")
                if (isinstance(intended, (int, float)) and isinstance(fitted, (int, float))
                        and intended > 0):
                    dev = abs(float(fitted) - float(intended)) / float(intended)
                    adherence = 100.0 - min(1.0, max(0.0, (dev - 0.05) / 0.25)) * 100.0
                    stability = min(stability, adherence)  # either fault lowers it
            add("tempo_stability", stability, n_notes / 4.0, "graded_take")

        chords = [n for n in notes if n.get("chord_notes")]
        if chords:
            # Grade each chord over its ASSESSED voices only. The chord analyzer
            # honestly abstains (detected_hz None) on a voice it can't isolate;
            # the PARENT grade folds that abstention to "missing" -> 0, hard-zeroing
            # a double stop that was otherwise in tune. Use the worst *heard* voice
            # instead (a double stop is only as good as its worse audible note),
            # skipping chords where no voice was assessed.
            pts = []
            for ch in chords:
                heard = [v for v in (ch.get("chord_notes") or [])
                         if isinstance(v, dict) and v.get("detected_hz")]
                if heard:
                    pts.append(min(_GRADE_POINTS.get(str(v.get("grade")), 0.0) for v in heard))
            if pts:
                add("double_stops", sum(pts) / len(pts), float(len(pts)), "graded_take")

        analysis = report.get("analysis") or {}
        steadiness = analysis.get("steadiness_cents")
        if isinstance(steadiness, (int, float)):
            # 0c wobble -> 100; 25c -> 0. This is PITCH steadiness within a note —
            # an honest, measurable signal — NOT tone quality (timbre/resonance),
            # which needs a spectral feature we don't have; low weight regardless.
            add("note_steadiness", 100.0 - 4.0 * float(steadiness), n_notes / 4.0, "graded_take")

        # NOTE: vibrato is NOT scored from takes. Coverage (fraction of sustained
        # notes with vibrato) is directionless — the score doesn't mark where
        # vibrato belongs, styles legitimately differ, and more isn't better. The
        # report still SHOWS rate/extent/coverage descriptively; the skill will be
        # measured by a controlled long-tone lab (rate/width/evenness vs norms).

        # NOTE: dynamics and tone-quality are NOT graded from audio. Dynamics needs
        # the score's dynamic markings as a reference (and a calibrated mic — phone
        # AGC flattens loudness); tone needs a spectral timbre model. Both are
        # declared teacher-observable (blind spots) in skills.py rather than faked.

        # A take explicitly flagged as a first read also observes sight reading:
        # how well they held pitch and time on a piece they'd never seen.
        #
        # This used to blend `pitch` (= report["pitch_score"]). When intonation
        # moved to the cents ramp above, that binding was deleted but these lines
        # weren't — leaving `pitch` an undefined name. Nothing sets sight_read
        # today, so it never fired; the first client to flag a first read would
        # have taken a NameError inside extract_observations, and with no try/except
        # on the ingest path (service.py) that 500s POST /student/sessions and
        # loses the ENTIRE session, not just this skill.
        #
        # Blend the same cents-derived intonation the ramp just produced, so
        # sight_reading stays on the honest signal rather than the conflated one.
        if session.metadata.get("sight_read"):
            base = [v for v in (intonation, rhythm) if isinstance(v, (int, float))]
            if base:
                add("sight_reading", sum(map(float, base)) / len(base),
                    n_notes / 2.0, "graded_take")

    # Weighted mean when one session carries several analyses of the same skill;
    # the source credited is the one that contributed the most weight.
    out: dict[str, tuple[float, float, str]] = {}
    for skill, triples in obs.items():
        total_w = sum(w for _, w, _ in triples)
        value = sum(v * w for v, w, _ in triples) / total_w
        src_w: dict[str, float] = {}
        for _, w, s in triples:
            src_w[s] = src_w.get(s, 0.0) + w
        out[skill] = (value, total_w, max(src_w, key=lambda s: src_w[s]))
    return out


# ---------------------------------------------------------------------------
# Updater
# ---------------------------------------------------------------------------


class BaselineUpdater(StudentModelUpdater):
    """EWMA per skill. α starts at 1 (first observation defines the level) and
    settles to 0.15, so estimates converge yet keep tracking real change."""

    name = "baseline-updater"

    def update(self, model: StudentModel, session: PracticeSession) -> ModelUpdate:
        engine = self.name + _V
        upd = ModelUpdate(engine=engine)

        flagged = sum(1 for r in session.analyses
                      if r.kind == "performance_report" and (r.payload or {}).get("warnings"))
        if flagged:
            upd.notes.append(f"skipped {flagged} flagged take(s) — bad-take warnings")

        for skill_id, (value, weight, source) in sorted(extract_observations(session).items()):
            prev = model.technical.get(skill_id)
            n = prev.observations
            # Weight scales fold-in speed, capped at the normal rate: a typical
            # graded take (~8+ notes) folds at full alpha; thin or passive
            # evidence (a lone chord, unscripted studio listening) nudges the
            # level instead of yanking it. First observation still defines it.
            alpha = max(0.15, 1.0 / (n + 1)) * min(1.0, weight / 8.0)
            level = value if prev.level is None else (1 - alpha) * prev.level + alpha * value
            recent = (list(prev.recent_observations) + [round(value, 2)])[-_RECENT_MAX:]
            consistency = None
            if len(recent) >= 3:
                # 0 spread -> 100; a 15-point take-to-take std -> 0.
                consistency = _clamp(100.0 - pstdev(recent) * (100.0 / 15.0))
            # Per-source evidence counts, carried on the estimate so any reader
            # can see the belief's provenance ("62, from 14 graded + 20 passive").
            src_counts = dict((prev.extras or {}).get("source_counts", {}))
            src_counts[source] = int(src_counts.get(source, 0)) + 1
            extras = {**(prev.extras or {}), "source_counts": src_counts}
            upd.skill_estimates[skill_id] = replace(
                prev,
                level=round(level, 2),
                confidence=round(min(0.95, 1.0 - math.exp(-(n + 1) / 6.0)), 3),
                observations=n + 1,
                consistency=None if consistency is None else round(consistency, 1),
                last_observed_at=session.started_at,
                engine=engine,
                recent_observations=recent,
                extras=extras,
            )
            # The raw observation (value, weight, source), for skill_history.
            upd.observations[skill_id] = (round(value, 2), round(weight, 2), source)
            upd.notes.append(f"{skill_id}: observed {value:.1f} ({source}) -> level {level:.1f}")

        upd.stats = self._fold_stats(model.stats, session)
        return upd

    @staticmethod
    def _fold_stats(prev: PerformanceStatistics, session: PracticeSession) -> PerformanceStatistics:
        stats = replace(prev, sources=dict(prev.sources))
        stats.sessions_count += 1
        stats.total_minutes = round(stats.total_minutes + (session.duration_minutes or 0.0), 1)
        stats.sources[session.source] = stats.sources.get(session.source, 0) + 1

        today, last = _day(session.started_at), _day(prev.last_session_at or "")
        if today != last:
            gap = None
            if last:
                gap = (datetime.fromisoformat(today) - datetime.fromisoformat(last)).days
            stats.current_streak_days = stats.current_streak_days + 1 if gap == 1 else 1
        if not last or today >= last:
            stats.last_session_at = session.started_at

        for rec in session.analyses:
            if (rec.payload or {}).get("warnings"):
                continue  # a clipped/quiet take can't set a personal best
            overall = (rec.summary or {}).get("overall")
            if isinstance(overall, (int, float)):
                if stats.best_overall_score is None or overall > stats.best_overall_score:
                    stats.best_overall_score = float(overall)
        stats.updated_at = now_iso()
        return stats


# ---------------------------------------------------------------------------
# Diagnosis
# ---------------------------------------------------------------------------

_WEAK_LEVEL = 65.0
_MIN_CONFIDENCE = 0.25


class BaselineDiagnosisEngine(DiagnosisEngine):
    """Symptoms = well-evidenced weak skills. Causes = typed-graph neighbours
    (see skills.SkillEdge) that are themselves measurably weak — never blames an
    unobserved skill, and weights suspicion by relation type (a weak prerequisite
    is a stronger suspect than a weak shared-mechanism skill)."""

    name = "baseline-diagnosis"

    def diagnose(
        self, model: StudentModel, recent_sessions: list[PracticeSession]
    ) -> Diagnosis:
        skills = model.technical.skills
        weak = sorted(
            (e for e in skills.values()
             if e.level is not None and e.level < _WEAK_LEVEL and e.confidence >= _MIN_CONFIDENCE),
            key=lambda e: e.level,
        )
        findings: list[Finding] = []
        for est in weak[:5]:
            causes = []
            skill_def = get_skill(est.skill_id)
            for edge in (skill_def.edges if skill_def else ()):
                cause = skills.get(edge.to)
                if cause and cause.level is not None and cause.level < est.level + 10:
                    rel_w = RELATION_WEIGHT.get(edge.relation, 0.4)
                    causes.append(CauseHypothesis(
                        skill_id=edge.to,
                        # Relation-weighted, still capped low (pedagogy prior, not
                        # learned) — a prerequisite can reach 0.45, a shared
                        # mechanism only ~0.2.
                        confidence=round(min(0.45, (0.2 + cause.confidence / 4) * rel_w), 2),
                        evidence=(f"{edge.to} is also weak (level {cause.level:.0f}) and is a "
                                  f"{edge.relation.replace('_', ' ')} {est.skill_id}"),
                    ))
            findings.append(Finding(
                id=f"f_{est.skill_id}",
                summary=f"{est.skill_id.replace('_', ' ')} is weak (level {est.level:.0f})",
                symptom_skills=[est.skill_id],
                causes=sorted(causes, key=lambda c: -c.confidence),
                severity=round(min(1.0, (_WEAK_LEVEL - est.level) / _WEAK_LEVEL + 0.2), 2),
                evidence=f"{est.observations} observations, confidence {est.confidence:.2f}",
            ))
        findings.sort(key=lambda f: -f.severity)
        return Diagnosis(findings=findings, generated_at=now_iso(), engine=self.name + _V)


# ---------------------------------------------------------------------------
# Exercise catalog (shared by recommender and generator)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CatalogExercise:
    id: str
    title: str
    target_skills: tuple[str, ...]
    difficulty: float
    instructions: str


EXERCISE_CATALOG: list[CatalogExercise] = [
    CatalogExercise("ex_scale_long_tones", "Slow scale with long tones", ("intonation", "note_steadiness"), 30,
                    "One octave, 4 beats per note against the drone. Adjust until beats disappear."),
    CatalogExercise("ex_octave_frame", "Octave hand-frame drill", ("double_stops", "intonation"), 55,
                    "Silent-place both fingers, check lower note, then upper, then together."),
    CatalogExercise("ex_shift_ladder", "One-finger shifting ladders", ("shifting",), 50,
                    "Slide 1st finger 1st→3rd position on one string, slow glissando, land silently."),
    CatalogExercise("ex_rhythm_subdivision", "Metronome subdivision switches", ("rhythm", "tempo_stability"), 35,
                    "Alternate quarters, eighths and triplets on one pitch; metronome on 2 and 4."),
    CatalogExercise("ex_open_string_lanes", "Open-string bow lanes", ("bow_control", "tone"), 25,
                    "Whole bows in one contact-point lane; watch the bridge gap stay constant."),
    CatalogExercise("ex_string_crossing_arps", "String-crossing arpeggios", ("string_crossing", "bow_control"), 45,
                    "Slur 3-string arpeggios; minimise elbow travel between levels."),
    CatalogExercise("ex_articulation_patterns", "Articulation patterns on a scale", ("articulation",), 50,
                    "Same scale four ways: legato, détaché, staccato, two-slurred-two-separate."),
    CatalogExercise("ex_vibrato_pulses", "Vibrato pulse drill", ("vibrato",), 55,
                    "Metronome 60: 2, then 3, then 4 even pulses per beat on a stopped note."),
    CatalogExercise("ex_dynamic_swells", "Dynamic swells", ("dynamics", "bow_control"), 40,
                    "4-beat crescendo + 4-beat decrescendo per note; keep pitch dead level."),
]

# Starter repertoire ladder: (built-in score id, title, rough level to start it).
_REPERTOIRE_LADDER: list[tuple[str, str, float]] = [
    ("twinkle", "Twinkle Variations", 0),
    ("scale", "Two-octave scale study", 25),
    ("minuet_g", "Minuet in G", 45),
    ("double_stops", "Double-stop study", 60),
]


def _goal_skills(model: StudentModel) -> dict[str, Goal]:
    """skill_id -> the active goal targeting it, so recommendations serving a
    stated objective (an audition, an exam) can be prioritized over generic
    weaknesses. Keeps the first (most recently updated) goal per skill."""
    out: dict[str, Goal] = {}
    for g in model.goals:
        if g.status != "active":
            continue
        sid = (g.target or {}).get("skill_id")
        if isinstance(sid, str) and sid:
            out.setdefault(sid, g)
    return out


# How much an active goal lifts a recommendation that serves it (priority is 0-1).
_GOAL_BOOST = 0.3
# How much a proven-effective ref (feedback loop) lifts its recommendation.
_EFFECT_BOOST = 0.2


class BaselineRecommendationEngine(RecommendationEngine):
    """Top finding (root cause first) -> catalog exercises; plus one repertoire
    suggestion matched to overall level. Recommendations that serve an active
    goal are boosted and cite it, so objectives outrank generic weaknesses.
    Skips refs already open on the model."""

    name = "baseline-recommendation"

    def recommend(self, model: StudentModel, diagnosis: Diagnosis) -> list[Recommendation]:
        engine = self.name + _V
        open_refs = {r.ref for r in model.recommendations if r.status == "open"}
        goal_skills = _goal_skills(model)
        # Feedback loop: refs the model has learned tend to precede gains for
        # this student (see behavior._recommendation_effects).
        effective = {h.extras.get("ref"): h for h in model.hypotheses
                     if h.id.startswith("rec_effect:") and h.extras.get("helpful")}
        recs: list[Recommendation] = []

        for finding in diagnosis.findings[:3]:
            # Address the most confident cause if there is one, else the symptom.
            target = finding.causes[0].skill_id if finding.causes else finding.symptom_skills[0]
            for ex in EXERCISE_CATALOG:
                if target in ex.target_skills and ex.id not in open_refs:
                    why = finding.summary
                    if finding.causes:
                        why += f" — likely rooted in {target.replace('_', ' ')}"
                    priority = finding.severity
                    goal = next((goal_skills[s] for s in ex.target_skills if s in goal_skills), None)
                    if goal is not None:
                        priority = min(1.0, priority + _GOAL_BOOST)
                        why += f" · supports your goal “{goal.title}”"
                    if ex.id in effective:
                        priority = min(1.0, priority + _EFFECT_BOOST)
                        why += " · has historically preceded your gains here"
                    recs.append(Recommendation(
                        id="", kind="exercise", ref=ex.id, title=ex.title,
                        reason=why, target_skills=list(ex.target_skills),
                        priority=round(priority, 2), engine=engine,
                    ))
                    open_refs.add(ex.id)
                    break

        if not any(r.kind == "repertoire" and r.status == "open" for r in model.recommendations):
            levels = [e.level for e in model.technical.skills.values() if e.level is not None]
            overall = sum(levels) / len(levels) if levels else 0.0
            fits = [r for r in _REPERTOIRE_LADDER if r[2] <= overall + 5]
            if fits:
                score_id, title, _ = fits[-1]
                recs.append(Recommendation(
                    id="", kind="repertoire", ref=f"builtin:{score_id}", title=title,
                    reason=f"Matches your current overall level ({overall:.0f})",
                    priority=0.4, engine=engine,
                ))
        # Highest priority first, so goal-aligned work leads the plan.
        recs.sort(key=lambda r: -r.priority)
        return recs


class CatalogExerciseGenerator(ExerciseGenerator):
    """Selects the closest catalog entry. Future engines compose MusicXML
    tailored to the student (set ``musicxml`` instead of ``catalog_ref``)."""

    name = "catalog-exercise"

    def generate(self, model: StudentModel, spec: ExerciseSpec) -> GeneratedExercise:
        def fit(ex: CatalogExercise) -> tuple[int, float]:
            overlap = len(set(spec.target_skills) & set(ex.target_skills))
            return (-overlap, abs(ex.difficulty - spec.difficulty))

        best = min(EXERCISE_CATALOG, key=fit)
        return GeneratedExercise(
            id=best.id, title=best.title, target_skills=list(best.target_skills),
            difficulty=best.difficulty, catalog_ref=best.id,
            instructions=best.instructions, engine=self.name + _V,
        )


# ---------------------------------------------------------------------------
# Planner
# ---------------------------------------------------------------------------


class BaselinePracticePlanner(PracticePlanner):
    """Warmup ~15%, targeted exercises ~55%, repertoire the rest. A
    ``focus_skill`` constraint reorders exercises toward that skill."""

    name = "baseline-planner"

    def plan(
        self,
        model: StudentModel,
        recommendations: list[Recommendation],
        constraints: PlanConstraints,
    ) -> PracticePlan:
        total = max(5, constraints.minutes)
        segments: list[PlanSegment] = []

        # n-of-1 experiment arm for today (see behavior.ACTIVE_EXPERIMENT). On
        # "with" days a short tuner warm-up leads the plan; on "without" days it
        # is deliberately absent. Transparent by design — the why says so.
        if assignment_arm(model.user_id, now_iso()[:10], ACTIVE_EXPERIMENT["id"]) == "with":
            segments.append(PlanSegment(
                activity="warmup", title=ACTIVE_EXPERIMENT["segment_title"], minutes=3,
                why=("Tentacle is testing whether tuner warm-ups improve YOUR intonation. "
                     "Today is a with-tuner day; some days deliberately aren't — that "
                     "contrast is what makes the answer trustworthy. Skip freely."),
                ref="tool:tuner", target_skills=["intonation"],
                experiment=ACTIVE_EXPERIMENT["id"],
            ))

        exercises = [r for r in recommendations
                     if r.kind == "exercise" and r.status == "open"
                     and "exercise" not in constraints.exclude]
        if constraints.focus_skill:
            exercises.sort(key=lambda r: (constraints.focus_skill not in r.target_skills, -r.priority))
        else:
            exercises.sort(key=lambda r: -r.priority)
        exercises = exercises[:3]

        warmup = max(3, round(total * 0.15))
        segments.append(PlanSegment(
            activity="warmup", title="Slow scale with drone", minutes=warmup,
            why="Ears on before fingers fast — tune the hand frame for everything after.",
            ref="ex_scale_long_tones", target_skills=["intonation", "note_steadiness"],
        ))

        exercise_budget = round(total * 0.55) if exercises else 0
        for i, rec in enumerate(exercises):
            share = exercise_budget // len(exercises) + (1 if i < exercise_budget % len(exercises) else 0)
            if share >= 2:
                segments.append(PlanSegment(
                    activity="exercise", title=rec.title, minutes=share,
                    why=rec.reason, ref=rec.ref, target_skills=list(rec.target_skills),
                ))

        used = sum(s.minutes for s in segments)
        if total - used >= 2:
            rep = next((r for r in recommendations if r.kind == "repertoire" and r.status == "open"), None)
            segments.append(PlanSegment(
                activity="repertoire",
                title=rep.title if rep else "Current piece",
                minutes=total - used,
                why="Apply today's technical work inside real music.",
                ref=rep.ref if rep else "",
            ))
        else:
            segments[-1].minutes += total - used

        return PracticePlan(segments=segments, total_minutes=total,
                            generated_at=now_iso(), engine=self.name + _V)


# ---------------------------------------------------------------------------
# Progress
# ---------------------------------------------------------------------------


class BaselineProgressAnalyzer(ProgressAnalyzer):
    """Least-squares slope per skill over the window; milestone = a tens
    boundary crossed upward; plateau = flat slope despite steady evidence."""

    name = "baseline-progress"

    def analyze(
        self,
        model: StudentModel,
        history: dict[str, list[dict]],
        window_days: int,
    ) -> ProgressReport:
        trends: list[SkillTrend] = []
        milestones: list[str] = []

        for skill_id, points in sorted(history.items()):
            pts = [p for p in points if p.get("level") is not None]
            slope = None
            plateau = False
            if len(pts) >= 3:
                t0 = datetime.fromisoformat(_day(pts[0]["at"]))
                xs = [(datetime.fromisoformat(_day(p["at"])) - t0).days for p in pts]
                ys = [float(p["level"]) for p in pts]
                span = max(xs) - min(xs)
                if span >= 7:
                    mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
                    denom = sum((x - mx) ** 2 for x in xs)
                    if denom > 0:
                        slope = round(sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / denom * 7, 2)
                        current = model.technical.get(skill_id)
                        plateau = (abs(slope) < 1.0 and len(pts) >= 4
                                   and (current.level or 0) < 85)
                if len(pts) >= 2 and int(ys[-1] // 10) > int(ys[0] // 10):
                    milestones.append(
                        f"{skill_id.replace('_', ' ')} crossed {int(ys[-1] // 10) * 10}"
                    )
            trends.append(SkillTrend(skill_id=skill_id, slope_per_week=slope,
                                     points=pts, plateau=plateau))

        improving = [t for t in trends if t.slope_per_week and t.slope_per_week > 0]
        parts = []
        if improving:
            best = max(improving, key=lambda t: t.slope_per_week)
            parts.append(f"fastest improvement: {best.skill_id} "
                         f"(+{best.slope_per_week:.1f}/week)")
        stuck = [t.skill_id for t in trends if t.plateau]
        if stuck:
            parts.append("plateaued: " + ", ".join(stuck))
        return ProgressReport(
            window_days=window_days, trends=trends, milestones=milestones,
            summary="; ".join(parts), generated_at=now_iso(), engine=self.name + _V,
        )
