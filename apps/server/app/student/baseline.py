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
from datetime import date, datetime, timedelta, timezone
from statistics import pstdev

from . import diagnostic
from .behavior import Experiment, assignment_arm
from .model import (
    Goal,
    PerformanceStatistics,
    PracticeSession,
    Recommendation,
    SkillEstimate,
    StudentEvent,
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


# Not every recording is an attempt. Record gets bumped in a pocket, the mic is
# left running through a chat, someone taps the case, a take is aborted a second
# in — the grader still returns a report, and its numbers describe silence and
# room noise rather than playing. Those numbers are near-zero, so folding them is
# the single most damaging thing ingest can do: one accidental take at "note
# accuracy 4" drags an EWMA that weeks of real practice built. The three
# signatures below are read straight off the report, with no extra client
# plumbing, so they also apply retroactively on `rebuild`.
#
# Deliberately conservative — every gate is set where "played badly" and "did not
# play" stop being distinguishable, so a genuinely struggling student is never
# censored. Whatever slips through needs an explicit human "that was an accident"
# (not built), which is why these thresholds must not be tuned up to try to catch
# everything.
#
# The work is done by coverage, NOT by note count. A row count is the length of
# the SCORE (or of the played prefix a "Stop & analyze" take was truncated to),
# not a measure of effort: validating on the real corpus, a 4-note floor censored
# val_ds_detune and val_ds_octave — deliberate two-chord double-stop takes. So the
# count floor only rejects a report with nothing in it to average, and coverage
# decides whether anyone actually played.
_MIN_GRADED_NOTES = 2
_MIN_BOW_SECONDS = 3.0    # mirrors BowCheck's MIN_TAKE_TICKS (15 ticks x 200 ms)
# Detected = the tracker heard a pitch at that note's window. Missing half the
# notes is a real (if bad) take — missing three quarters means the audio isn't
# this piece at all: nobody played, or the wrong thing was played, and either way
# nothing about THIS score's notes was measured. Measured on real audio: every
# take in recording_protocol/real reads 93-100% heard (including the deliberately
# wrong-note and skipped-note ones), while silence, room noise and a one-second
# blip graded against a real sheet all read 0%. Nothing sits near the line.
_NOTHING_PLAYED = 0.25


def _gradeable(notes: list[dict]) -> list[dict]:
    """Note rows that carry a pitch target — rests and structural rows dropped."""
    return [n for n in notes
            if float(n.get("target_hz") or 0.0) > 0.0 or n.get("chord_notes")]


def _detected_fraction(rows: list[dict]) -> float:
    """Share of gradeable rows where a pitch was actually heard. Computed from the
    rows (not the server's coverage warning) so it survives a stripped or
    older-client payload — and so `rebuild` re-decides with today's rule."""
    if not rows:
        return 0.0
    def sounded(n: dict) -> bool:
        hz = n.get("detected_hz")
        if isinstance(hz, (int, float)) and not isinstance(hz, bool) and float(hz) > 0.0:
            return True
        # A chord parent legitimately reads "missing" when the analyzer abstained
        # on one voice (see the double_stops fold) — the chord was still heard if
        # any voice was, so ask the voices rather than the parent.
        if any(sounded(v) for v in (n.get("chord_notes") or []) if isinstance(v, dict)):
            return True
        # Slim payloads (older clients, history replays) drop detected_hz; any
        # grade but "missing" means the note was heard.
        return "detected_hz" not in n and n.get("grade") not in (None, "missing")

    return sum(1 for n in rows if sounded(n)) / len(rows)


def take_censor_reason(report: dict) -> str | None:
    """Why this graded take must not move ANY skill estimate, or None when it may.

    The reason is a short human phrase — it rides on the session summary's notes,
    so "why didn't that take change my level" is answerable from the record
    instead of from the source. Note that a low-coverage take is NOT censored
    here: coverage between `_NOTHING_PLAYED` and the server's 60% warning is a
    real take with missed notes, which `extract_observations` folds at reduced
    weight (missed notes are note accuracy's own signal)."""
    warnings = report.get("warnings") or []
    if warnings and not all("notes were detected" in str(w) for w in warnings):
        # Audio-quality problems (clipping, too quiet, empty…): the take's
        # numbers must not move any skill estimate — a garbage take folded
        # into an EWMA poisons weeks of history.
        return "audio quality"
    rows = _gradeable([n for n in (report.get("notes") or []) if isinstance(n, dict)])
    if len(rows) < _MIN_GRADED_NOTES:
        return f"nothing to grade ({len(rows)} notes)"
    heard = _detected_fraction(rows)
    if heard < _NOTHING_PLAYED:
        return f"nothing played ({round(100 * heard)}% of notes heard)"
    return None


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
    """The 0-100 difficulty of the piece a take was on (``session.piece['difficulty']``,
    resolved by the service from the library's algorithmic grade at fold time, or
    client-sent); None otherwise (no adjustment applied)."""
    d = (getattr(session, "piece", None) or {}).get("difficulty")
    if isinstance(d, (int, float)) and not isinstance(d, bool) and 0.0 <= float(d) <= 100.0:
        return float(d)
    return None


# How many distinct `source` tags stats.sources keeps before folding the rest
# into OTHER_SOURCE. The app sends five; this is room for future tools, not for
# a per-session key.
MAX_SOURCE_KEYS = 16
OTHER_SOURCE = "other"


def _day(iso: str) -> str:
    """The calendar day of a stored timestamp — or "" when it isn't one.

    Stored rows are only as good as whatever wrote them, and the date arithmetic
    below (streaks, trend spans) calls fromisoformat on this. Returning "" for an
    unreadable stamp lets each caller skip that row instead of raising, so one bad
    value costs a single session's contribution rather than every read of the
    account's model for ever after."""
    day = (iso or "")[:10]
    try:
        date.fromisoformat(day)
    except ValueError:
        return ""
    return day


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
    # A stamp from the future is a device's clock, not practice that has happened —
    # and one of them sits ahead of every real point, so the trailing window below
    # empties and velocity reads "unknown" until that date actually arrives.
    now = datetime.now(timezone.utc)
    parsed = [(t, lv) for t, lv in parsed if t <= now]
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


def _parse_iso(ts: str) -> datetime:
    """Read a stored stamp as an AWARE UTC datetime (same coercion as
    model._parse_iso and behavior._stamp).

    Naive is the dangerous case, not the malformed one: "2026-06-01T10:00:00" is
    valid ISO, so it parses, and only blows up on the subtraction that follows —
    with a TypeError, which the ``except ValueError`` guards around here do not
    catch. Coercing at the parse means one legacy row cannot take out the whole
    recommendation step."""
    return _as_utc(datetime.fromisoformat(ts.replace("Z", "+00:00")))


def _as_utc(dt: datetime) -> datetime:
    """Rows written before timestamps were normalised can still be naive; read one
    as UTC rather than let it meet an aware datetime and raise."""
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


# ---------------------------------------------------------------------------
# Observation extraction — report JSON -> {skill_id: (value 0-100, weight)}
# ---------------------------------------------------------------------------


# Skills no generic extractor can read off a take, but that a TARGETED drill makes
# observable — the drill is constructed so its own accuracy is the skill. Seeded only
# when a diagnostic probe declares them (see the drill block in extract_observations).
_DRILL_SKILLS: frozenset[str] = frozenset({"shifting", "string_crossing"})


def extract_observations(session: PracticeSession) -> dict[str, tuple[float, float, str]]:
    """Read every analysis payload on the session and produce per-skill
    observations as (value 0-100, weight, source). ``source`` is the modality
    the evidence came from (``graded_take`` | ``passive_studio`` | future
    ``teacher`` / ``vision``) — kept so the reasoning chain stays inspectable.
    Defensive throughout: payloads are client-supplied JSON and older reports
    lack newer fields. Weight ~ amount of evidence (note count)."""

    obs: dict[str, list[tuple[float, float, str]]] = {}
    piece_difficulty = _piece_difficulty(session)
    # A diagnostic probe declares exactly which skills it is allowed to seed. Outside
    # the placement this is None and nothing is filtered — ordinary practice still
    # seeds everything it legitimately observes.
    probe_reveals = diagnostic.reveals_for(session.metadata.get("diagnostic_probe"))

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
        if rec.kind == "bow_report":
            # Open-string bow-control warm-up, graded on-device (practice/bowScore.ts).
            # The client sends ONE representative score per take — the median of its
            # rolling 0-100 meter over the actively-bowed span — plus a weight in
            # seconds of sounding audio. This is the one skill we measure WITHOUT a
            # score reference that is still honest: the target is a known invariant
            # (a straight, even, unbroken tone), so distance from it is real signal —
            # unlike reference-free intonation, which we deliberately drop above.
            # No piece is involved, so the `bow_take` source skips difficulty scaling.
            #
            # A bow take carries no score to disagree with, so the accidental-take
            # gate that guards graded takes has nothing to read: the only thing
            # separating a warm-up from a knock against the mic is how long the
            # tone actually sounded. BowCheck already refuses to submit under
            # _MIN_BOW_SECONDS of steady bowing (MIN_TAKE_TICKS); enforce it here
            # too, so a stale client or a replayed payload can't seed the estimate
            # off a blip. Missing seconds are trusted (older clients) rather than
            # rejected — the take still had to clear the client's own gate.
            payload = rec.payload or {}
            bow = payload.get("bow")
            secs = payload.get("sounding_seconds")
            sounded = float(secs) if isinstance(secs, (int, float)) and not isinstance(secs, bool) else None
            if isinstance(bow, (int, float)) and (sounded is None or sounded >= _MIN_BOW_SECONDS):
                add("bow_control", float(bow), sounded if sounded else 4.0, "bow_take")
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

        # Accidental activations, room noise, aborted takes and unusable audio
        # teach nothing — see take_censor_reason.
        if take_censor_reason(report) is not None:
            continue

        warnings = report.get("warnings") or []
        low_coverage_only = bool(warnings) and all("notes were detected" in str(w) for w in warnings)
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
        accuracy: float | None = None
        if acc_rows and aligned:
            correct = sum(1 for n in acc_rows if _note_correct(n))
            accuracy = 100.0 * correct / len(acc_rows)
            add("note_accuracy", accuracy, float(len(acc_rows)), "graded_take")

        # Rhythm accuracy — and the tempo-stability strand below — are read off
        # the same score-to-audio grid that `_alignment_ok` judges. When that grid
        # failed, every `timing_ms_off` measures the misalignment rather than the
        # player, so both are censored alongside note accuracy instead of folded.
        # (This is also the second net under noise: a take of room sound that gets
        # past the coverage floor almost always trips the alignment run.)
        rhythm = report.get("rhythm_score") if aligned else None
        if isinstance(rhythm, (int, float)):
            add("rhythm", float(rhythm), n_notes, "graded_take")

        # Tempo stability = consistency of the pulse, measured as the jitter
        # (spread) of per-note timing offsets around the grid. Distinct from
        # rhythm accuracy: a player can be inaccurate-but-even or accurate-but-
        # erratic. Derived from data already in the report; low weight, provisional
        # slope (0 ms jitter -> 100, 150 ms -> 0) pending calibration.
        timings = [float(x["timing_ms_off"]) for x in notes
                   if isinstance(x.get("timing_ms_off"), (int, float))]
        if len(timings) >= 4 and aligned:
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

        # Targeted-drill skills. `shifting` and `string_crossing` have no generic
        # extractor — nothing in a performance report says "that was a shift" — which
        # is why skills.py declared them vision/teacher-only. A DRILL changes that:
        # the shift-and-return exercise is built so every second note is the landing
        # after a shift, and the bariolage so every note is a crossing. On those
        # exercises the take's own accuracy IS the skill, the same argument that makes
        # the reference-free bow take honest (a known target). Only fires for a probe
        # that declares the skill, so ordinary practice never fakes these.
        if probe_reveals and aligned:
            for skill in sorted(probe_reveals & _DRILL_SKILLS):
                parts = [v for v in (intonation, accuracy) if isinstance(v, (int, float))]
                if parts:
                    add(skill, sum(parts) / len(parts), float(len(acc_rows)), "graded_take")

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
        # A diagnostic probe seeds ONLY what it declares. Without this the probes
        # cross-contaminate: the slow intonation probe emitted rhythm and
        # tempo_stability (and, being source="scales", took the tempo-adherence
        # penalty against a tempo its own instructions tell the player to ignore),
        # while the timing probe re-seeded intonation at a faster tempo. Isolating
        # here rather than in the client keeps it true for any future renderer.
        if probe_reveals is not None and skill not in probe_reveals:
            continue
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

        # Say WHY a take taught nothing, on the session itself: censoring is
        # invisible otherwise ("I recorded, why did nothing move?"), and these
        # notes are what a support answer or a threshold review reads.
        for rec in session.analyses:
            if rec.kind != "performance_report":
                continue
            reason = take_censor_reason(rec.payload or {})
            if reason:
                upd.notes.append(f"skipped take — {reason}")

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
        # The key set is bounded, not just the key: `sources` lives in the one
        # stats row every model load parses, and the app sends a fixed handful of
        # tags, so a stream of never-seen ones is not a new kind of practice but a
        # row growing with the log. Past the ceiling they share one bucket.
        source = session.source
        if source not in stats.sources and len(stats.sources) >= MAX_SOURCE_KEYS:
            source = OTHER_SOURCE
        stats.sources[source] = stats.sources.get(source, 0) + 1

        # Days are the student's own, not UTC's. The stamp is normalised to UTC at
        # the boundary and the client stamps the moment it posts, so folding on
        # the stamp's day put a Monday-morning session in Seoul on Sunday (a gap
        # of two → streak reset) and split one Los Angeles evening across two
        # days (a streak of two from one sitting) — while Home, which counts
        # local days on the device, showed the student a different number. The
        # client now sends the day on its own clock; a session without one (an
        # older client, an older row on replay) falls back to the stamp's day,
        # which is all it ever had.
        #
        # The log is therefore mixed for a while: rows posted before the client
        # sent days count on UTC days, rows after it on local days. The seam is
        # the first local-day session after the last UTC-day one, and it is off
        # by a day exactly once, for a student whose practice hour sits on the
        # other side of 00:00Z: west of Greenwich an evening's UTC day is the
        # local tomorrow, so the next local evening reads as the same day (gap 0,
        # the count holds a day late); east of it a morning's UTC day is the local
        # yesterday, so the next local morning reads as two days on (gap 2, the
        # count restarts). It heals by itself: from then on every row has a day,
        # and a replay of rows re-posted with days folds them all on the
        # student's clock. Old rows are not re-bucketed here; `tz` on the newer
        # ones is what would let a later pass do that.
        today = _day(session.day_key())
        # Remember the clock the day was read on, newest session that named one.
        # This is what lets the API say which zone the streak is counted in, and
        # "" tells a reader the count so far has only ever seen UTC days.
        if session.tz:
            stats.streak_tz = session.tz
        last = _day(prev.last_session_day or prev.last_session_at or "")
        # A watermark in the FUTURE is a device's clock, not practice: left standing
        # it never moves (nothing real is ever `>=` it), so every later session reads
        # a negative gap and resets the streak to 1 for ever. Drop it and let this
        # session re-seat it — the same self-healing as an unreadable day below.
        # Tomorrow is not the future here: a local day runs up to fourteen hours
        # ahead of UTC, so a student east of the date line practising on their
        # morning of the 15th is on UTC's 14th, and that day must stand.
        if last > _day((datetime.now(timezone.utc) + timedelta(days=1)).isoformat()):
            last = ""
        # An unreadable day (a legacy row written before timestamps were validated)
        # contributes nothing rather than raising: the streak simply doesn't advance,
        # and the next good session overwrites last_session_at, so the account heals.
        if today and today != last:
            gap = (date.fromisoformat(today) - date.fromisoformat(last)).days if last else None
            if gap == 1:
                stats.current_streak_days += 1
            elif gap is None or gap > 1:
                # No previous session, or a real day missed. Start again at 1.
                stats.current_streak_days = 1
            # gap < 0 falls through deliberately: this session PREDATES the
            # watermark, and something that already happened cannot end a streak.
            # The client really does deliver stamps out of order — a studio session
            # is posted when it ENDS, carrying the time it STARTED, so practising
            # across midnight posts Tuesday's take first and Monday's studio session
            # after it. Resetting on a negative gap wiped the streak of anyone who
            # practises late, on the one night they practised hardest. The
            # last_session_at line below already refuses to move backwards; this is
            # the same guard for the count beside it.
        if today and (not last or today >= last):
            stats.last_session_at = session.started_at
            stats.last_session_day = today

        for rec in session.analyses:
            # A take that taught the skill model nothing can't set a personal
            # best either — same bar, so the headline number and the estimates
            # never disagree about which takes counted.
            if rec.kind == "performance_report" and take_censor_reason(rec.payload or {}):
                continue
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
    weaknesses. Keeps the first (most recently updated) goal per skill.

    Accepts both ``target["skill_id"]`` (one skill) and ``target["skill_ids"]``
    (several) — an event-shaped goal like "audition" legitimately spans skills.
    """
    out: dict[str, Goal] = {}
    for g in model.goals:
        if g.status != "active":
            continue
        target = g.target or {}
        ids: list[str] = []
        one = target.get("skill_id")
        if isinstance(one, str) and one:
            ids.append(one)
        many = target.get("skill_ids")
        if isinstance(many, list):
            ids.extend(s for s in many if isinstance(s, str) and s)
        for sid in ids:
            out.setdefault(sid, g)
    return out


# How much an active goal lifts a recommendation that serves it (priority is 0-1).
# This is the boost for a goal with NO date; a dated goal scales it by urgency so
# an audition next week outranks an open-ended aspiration. See _goal_boost().
_GOAL_BOOST = 0.3

# --- Dates: urgency and milestone phasing ------------------------------------
#
# TUNABLE PEDAGOGY. These boundaries and mixes are a deliberate, defensible
# default, not a measured result — the same kind of knob as the diagnostic probe
# spec. Change the numbers here to change the coaching; no logic depends on the
# particular values.

# A dated goal/milestone this far out (or further) gets no urgency lift at all;
# at 0 days remaining it gets the full lift.
_URGENCY_HORIZON_DAYS = 56          # 8 weeks

# Milestone phases by days remaining. "build" is everything beyond polish.
_PHASE_POLISH_DAYS = 21             # <= 21 days out: polish
_PHASE_TAPER_DAYS = 7               # <= 7 days out: taper

# Share of the session spent on warmup / targeted exercises / repertoire, per
# phase. Further out favours technique; closer favours playing the actual piece
# through. Each row must leave the remainder for repertoire.
_PHASE_MIX: dict[str, tuple[float, float]] = {
    # phase:    (warmup, exercises)   -- repertoire gets the rest
    "build":    (0.15, 0.55),         # the historical default mix
    "polish":   (0.15, 0.35),
    "taper":    (0.15, 0.20),
}

# Practice is expected to peak in the days before a recurring commitment (the
# weekly lesson): inside this window the plan leans the same way "polish" does.
_LESSON_RUNUP_DAYS = 2


def _parse_day(day: str | None) -> "datetime | None":
    """A ``YYYY-MM-DD`` (or ISO timestamp) prefix as a date, or None if unusable."""
    if not day or not isinstance(day, str):
        return None
    try:
        return datetime.strptime(day[:10], "%Y-%m-%d")
    except ValueError:
        return None


def days_until(day: str | None, today: str | None = None) -> int | None:
    """Whole days from ``today`` to ``day``. Negative when already past."""
    target = _parse_day(day)
    if target is None:
        return None
    ref = _parse_day(today) or _parse_day(now_iso())
    if ref is None:
        return None
    return (target - ref).days


def next_occurrence_days(event: StudentEvent, today: str | None = None) -> int | None:
    """Days until this event next happens.

    One-off events answer from ``starts_on``. Weekly ones answer from
    ``weekday`` (0=Mon..6=Sun): 0 when it is today, else 1..7. A weekly event
    whose first occurrence is still in the future answers from that date, so a
    lesson starting next month doesn't claim to be "in 3 days" today.
    """
    ref = _parse_day(today) or _parse_day(now_iso())
    if ref is None:
        return None
    start = _parse_day(event.starts_on)
    if event.weekday is None:
        return None if start is None else (start - ref).days
    if not isinstance(event.weekday, int) or not 0 <= event.weekday <= 6:
        return None
    if start is not None and start > ref:
        return (start - ref).days
    return (event.weekday - ref.weekday()) % 7


def _urgency(days: int | None) -> float:
    """0..1 lift factor from days remaining. Past-due stays at full urgency —
    an overdue goal is not less important, it's more."""
    if days is None:
        return 0.0
    if days <= 0:
        return 1.0
    if days >= _URGENCY_HORIZON_DAYS:
        return 0.0
    return 1.0 - (days / _URGENCY_HORIZON_DAYS)


def _goal_boost(goal: Goal, today: str | None = None) -> float:
    """How much this goal lifts a recommendation serving it.

    Undated goals keep the historical flat boost. A dated goal ranges from half
    that (far out) to double (due now), so stated deadlines actually reorder the
    plan instead of merely being stored.
    """
    if not goal.target_date:
        return _GOAL_BOOST
    return _GOAL_BOOST * (0.5 + 1.5 * _urgency(days_until(goal.target_date, today)))


def milestone_phase(days: int | None) -> str:
    """"build" | "polish" | "taper" from days remaining before a milestone."""
    if days is None:
        return "build"
    if days <= _PHASE_TAPER_DAYS:
        return "taper"
    if days <= _PHASE_POLISH_DAYS:
        return "polish"
    return "build"


def next_milestone(model: StudentModel, today: str | None = None) -> tuple[StudentEvent | None, int | None]:
    """The soonest active milestone still ahead (or today), with days remaining.

    Past milestones are ignored: the audition you already played shouldn't keep
    shaping the plan.
    """
    best: tuple[StudentEvent | None, int | None] = (None, None)
    for ev in model.events:
        if ev.status != "active" or ev.kind != "milestone":
            continue
        days = days_until(ev.starts_on, today)
        if days is None or days < 0:
            continue
        if best[1] is None or days < best[1]:
            best = (ev, days)
    return best


def days_to_commitment(model: StudentModel, today: str | None = None) -> int | None:
    """Days until the soonest active recurring commitment (e.g. the weekly lesson)."""
    best: int | None = None
    for ev in model.events:
        if ev.status != "active" or ev.kind != "commitment":
            continue
        days = next_occurrence_days(ev, today)
        if days is None or days < 0:
            continue
        if best is None or days < best:
            best = days
    return best


def in_blackout(model: StudentModel, today: str | None = None) -> bool:
    """True when ``today`` falls inside an active blackout (travel, exam week)."""
    ref = _parse_day(today) or _parse_day(now_iso())
    if ref is None:
        return False
    for ev in model.events:
        if ev.status != "active" or ev.kind != "blackout":
            continue
        start = _parse_day(ev.starts_on)
        if start is None or start > ref:
            continue
        end = _parse_day(ev.ends_on) or start
        if ref <= end:
            return True
    return False


def plan_phase(model: StudentModel, today: str | None = None) -> str:
    """The phase the session plan should use.

    A milestone countdown wins outright. Absent one, the run-up to a recurring
    commitment (the weekly lesson) leans "polish" — you play things through
    before a lesson rather than starting new technique.
    """
    _, days = next_milestone(model, today)
    if days is not None:
        return milestone_phase(days)
    lesson = days_to_commitment(model, today)
    if lesson is not None and lesson <= _LESSON_RUNUP_DAYS:
        return "polish"
    return "build"


def _repertoire_why(model: StudentModel, phase: str, today: str | None = None) -> str:
    """Say WHY today's mix looks like it does, naming the date responsible.

    The plan is meant to be legible: if an audition just shrank the technique
    block, the player should be told that, not left to notice it.
    """
    event, days = next_milestone(model, today)
    if event is not None and days is not None and phase in ("polish", "taper"):
        when = "today" if days == 0 else "tomorrow" if days == 1 else f"in {days} days"
        if phase == "taper":
            return (f"{event.title} is {when} — run it through as a performance. "
                    "Nothing new this close; trust what's already in the hands.")
        return (f"{event.title} is {when} — more playing through, less new technique, "
                "so the piece settles.")
    lesson = days_to_commitment(model, today)
    if lesson is not None and lesson <= _LESSON_RUNUP_DAYS and phase == "polish":
        when = "today" if lesson == 0 else "tomorrow" if lesson == 1 else f"in {lesson} days"
        return f"Your lesson is {when} — play it through so you arrive ready to be heard."
    return "Apply today's technical work inside real music."


# How much a proven-effective ref (feedback loop) lifts its recommendation.
_EFFECT_BOOST = 0.2

# Cool-downs for refs the student closed, in days (TUNABLE PEDAGOGY, same knob
# class as _PHASE_MIX). A dismissal is a "no, not this" — respect it for two
# weeks rather than re-minting the same exercise on the very next take. A
# completion just means "done recently": a few days keeps the plan varied
# without hiding useful repetition for long.
_DISMISS_COOLDOWN_DAYS = 14.0
_DONE_COOLDOWN_DAYS = 3.0


def _cooling_refs(recently_closed: list[Recommendation] | None,
                  now: str | None = None) -> set[str]:
    """Refs still inside their post-close cool-down. Closed recs without a
    usable timestamp (pre-``closed_at`` rows) get no cool-down — resurfacing an
    old dismissal beats blocking a ref forever on unknown age."""
    out: set[str] = set()
    ref_now = _parse_iso(now or now_iso())
    for rec in recently_closed or []:
        stamp = rec.closed_at or rec.completed_at
        if not stamp:
            continue
        try:
            days = (ref_now - _parse_iso(stamp)).total_seconds() / 86_400.0
        except (ValueError, TypeError, AttributeError):
            continue
        limit = (_DISMISS_COOLDOWN_DAYS if rec.status == "dismissed"
                 else _DONE_COOLDOWN_DAYS)
        if days <= limit:
            out.add(rec.ref)
    return out


class BaselineRecommendationEngine(RecommendationEngine):
    """Top finding (root cause first) -> catalog exercises; plus one repertoire
    suggestion matched to overall level. Recommendations that serve an active
    goal are boosted and cite it, so objectives outrank generic weaknesses.
    Skips refs already open on the model and refs inside their post-close
    cool-down (see _cooling_refs)."""

    name = "baseline-recommendation"

    def recommend(
        self,
        model: StudentModel,
        diagnosis: Diagnosis,
        recently_closed: list[Recommendation] | None = None,
    ) -> list[Recommendation]:
        engine = self.name + _V
        open_refs = {r.ref for r in model.recommendations if r.status == "open"}
        open_refs |= _cooling_refs(recently_closed)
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
                        priority = min(1.0, priority + _goal_boost(goal))
                        why += f" · supports your goal “{goal.title}”"
                        left = days_until(goal.target_date)
                        if left is not None:
                            why += (
                                " (due today)" if left == 0
                                else f" ({abs(left)} days overdue)" if left < 0
                                else f" (in {left} days)"
                            )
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
            # A cooling best-fit skips repertoire entirely rather than falling
            # back a rung: the student said "not now" to their level's piece,
            # and recommending an outgrown one instead would read as a demotion.
            if fits and f"builtin:{fits[-1][0]}" not in open_refs:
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
        experiment: Experiment | None = None,
    ) -> PracticePlan:
        total = max(5, constraints.minutes)
        segments: list[PlanSegment] = []

        # Today's n-of-1 arm. The service picks WHICH experiment is running from
        # the journaled ledger (behavior.active_experiment) and hands it in; the
        # planner stays a pure function of its inputs. On "with" days the
        # experiment's segment is injected, on "without" days it is deliberately
        # absent. Transparent by design — the why says so.
        exp_segment: PlanSegment | None = None
        if experiment is not None and assignment_arm(
                model.user_id, now_iso()[:10], experiment.id) == "with":
            exp_segment = PlanSegment(
                activity=experiment.segment_activity, title=experiment.segment_title,
                minutes=experiment.segment_minutes, why=experiment.segment_why,
                ref=experiment.segment_ref, target_skills=list(experiment.segment_skills),
                experiment=experiment.id,
            )
            if experiment.segment_position == "lead":
                segments.append(exp_segment)

        exercises = [r for r in recommendations
                     if r.kind == "exercise" and r.status == "open"
                     and "exercise" not in constraints.exclude]
        if constraints.focus_skill:
            exercises.sort(key=lambda r: (constraints.focus_skill not in r.target_skills, -r.priority))
        else:
            exercises.sort(key=lambda r: -r.priority)
        exercises = exercises[:3]

        # Dates reshape the mix: further from a milestone favours technique,
        # closer favours playing the piece through. See _PHASE_MIX.
        phase = plan_phase(model)
        warmup_share, exercise_share = _PHASE_MIX.get(phase, _PHASE_MIX["build"])

        warmup = max(3, round(total * warmup_share))
        segments.append(PlanSegment(
            activity="warmup", title="Slow scale with drone", minutes=warmup,
            why="Ears on before fingers fast — tune the hand frame for everything after.",
            ref="ex_scale_long_tones", target_skills=["intonation", "note_steadiness"],
        ))

        exercise_budget = round(total * exercise_share) if exercises else 0
        for i, rec in enumerate(exercises):
            share = exercise_budget // len(exercises) + (1 if i < exercise_budget % len(exercises) else 0)
            if share >= 2:
                segments.append(PlanSegment(
                    activity="exercise", title=rec.title, minutes=share,
                    why=rec.reason, ref=rec.ref, target_skills=list(rec.target_skills),
                ))

        used = sum(s.minutes for s in segments)

        # A "mid" experiment segment (the planned break) lands after the
        # technique work and before the piece, and comes out of the playing
        # budget — spending playing minutes IS the cost the experiment is
        # testing. Skipped when the plan is too short to leave real repertoire
        # time after it: an un-delivered arm dilutes the effect but, because
        # outcomes are compared by ASSIGNMENT, cannot bias it.
        if (exp_segment is not None and experiment is not None
                and experiment.segment_position == "mid"
                and total - used - exp_segment.minutes >= 2):
            segments.append(exp_segment)
            used += exp_segment.minutes

        if total - used >= 2:
            rep = next((r for r in recommendations if r.kind == "repertoire" and r.status == "open"), None)
            segments.append(PlanSegment(
                activity="repertoire",
                title=rep.title if rep else "Current piece",
                minutes=total - used,
                why=_repertoire_why(model, phase),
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
            # A point with an unreadable timestamp is dropped, not parsed: the span
            # arithmetic below would otherwise raise and take the whole progress
            # report with it.
            pts = [p for p in points if p.get("level") is not None and _day(p.get("at") or "")]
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
