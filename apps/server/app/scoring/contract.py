"""Scoring data contract (Phase 4 — score-based scoring).

Adapted from the intonation engine in https://github.com/29ken/main-tentacles
(the "data contract" idea and shapes are from that project). It defines the
exact shapes that flow between the two halves of the scoring engine:

    score pipeline  (MusicXML)   -> list[ExpectedNote]   ("what should be played")
    audio pipeline  (recording)  -> list[PitchPoint]     ("what was played")
    alignment + scoring          -> PerformanceReport

Scoring wants target_hz + beats directly, so these types stay self-contained
rather than sharing note structs with other subsystems.
"""

from __future__ import annotations

import json
from typing import NamedTuple
from dataclasses import asdict, dataclass, field


@dataclass
class ExpectedNote:
    """One note, rest, or chord (double stop) the score says should be played.

    For a single note ``chord_hzs`` is empty and ``pitch_name``/``target_hz`` carry
    it. For a double stop / chord both lists hold every simultaneous pitch (low to
    high), and ``pitch_name``/``target_hz`` mirror the lowest one for back-compat.
    """

    index: int
    pitch_name: str        # e.g. "A4", "C#5", or "rest"
    target_hz: float       # ideal frequency at A4=440 (0.0 for a rest)
    beat_start: float      # beats from the top of the piece
    duration_beats: float
    is_rest: bool = False
    chord_names: list[str] = field(default_factory=list)   # all pitches, low->high
    chord_hzs: list[float] = field(default_factory=list)   # their target Hz, low->high
    # Expressive intonation: how many cents SHARP this note may legitimately be
    # played (leading tone / tonicisation), 0 for an ordinary note. Set by the score
    # pipeline when annotate_expressive=True; used only in expressive grading.
    expressive_bonus: float = 0.0
    expressive_role: str = ""   # e.g. "leading tone", "secondary leading tone"
    # Printed measure number (music21 measureNumber; a pickup bar is 0). None when
    # the source had no measure info. Drives weakest-measure coaching + drills.
    measure: int | None = None
    # How the note is attacked/connected, from the score's articulation markings:
    # "staccato" (detached/short), "legato" (slurred or tenuto — connected), or ""
    # (no marking — play normally). Used only by the listen-only melody preview to
    # shape note length/attack; scoring ignores it.
    articulation: str = ""
    # How LOUD the score says to play this note: the dynamic in force at its onset
    # (pp .15 … mf .55 … ff .85), carried straight from music21's volumeScalar. None
    # when the piece is unmarked. Like `articulation`, this is for the listen-only
    # preview — scoring grades pitch and timing, not loudness.
    velocity: float | None = None

    @property
    def is_chord(self) -> bool:
        """A double stop / chord = two or more simultaneous pitches."""
        return len(self.chord_hzs) >= 2


class MaskedVoice(NamedTuple):
    """An expected pitch with no evidence of its own: every partial it has sits under a
    lower stop's coincident partial (octave, unison, twelfth), and nothing independent
    stands above the noise. Distinct from ``None`` (looked for it, found nothing) — the
    energy IS there, at ``shared_hz``; one microphone just cannot say whose it is. The
    grader treats the pair as one event (see scoring.score_chord)."""

    shared_hz: float


@dataclass
class PitchResult:
    """One graded pitch within a chord (double stop)."""

    pitch_name: str
    target_hz: float
    detected_hz: float | None
    cents_off: float | None
    grade: str                   # "green" | "yellow" | "red" | "missing"
    # "What did you actually play?" — when the expected pitch isn't found in its tight
    # window, ChordAnalyzer.identify() hunts wider to name the note that WAS played here
    # (a neighbour misread, e.g. F instead of E). Feedback only — does not affect the
    # grade. All None when the expected note was found, or nothing identifiable was.
    played_name: str | None = None     # nearest note actually heard, e.g. "F4"
    played_hz: float | None = None
    played_cents: float | None = None  # signed cents of the played note vs played_name
    # True when this voice could not be measured on its own — every partial it has
    # coincides with a lower stop's (an octave, unison or twelfth) — and was graded as
    # ONE EVENT with that stop: its reading is the lower voice's coincident partial, so
    # an in-tune lower voice makes the pair in tune. One microphone cannot tell that
    # pair from a lower voice played alone, and the grader gives the benefit of the
    # doubt (Ken's ruling, audit b1#89) rather than mark a staple exercise "missing".
    # Reports may say "assumed from the lower note"; the grade counts.
    assumed: bool = False


@dataclass
class PitchPoint:
    """One pitch measurement from the recording."""

    timestamp_ms: int
    detected_hz: float
    confidence: float      # 0.0 - 1.0


@dataclass
class NoteMetrics:
    """Expressive/tone metrics for one played note, beyond pure right/wrong pitch.

    All optional (None when unmeasurable, e.g. a too-short or undetected note).
    Computed in ``analysis.py`` from the note's pitch contour + loudness envelope;
    purely additive to ``NoteResult`` so the core grade is unaffected.
    """

    vibrato_rate_hz: float | None = None      # oscillations per second (~5-7 is typical)
    vibrato_extent_cents: float | None = None # peak-to-peak pitch swing of the vibrato
    vibrato_eligible: bool = False            # note was long enough to LOOK for vibrato
                                              # (the honest denominator for coverage)
    steadiness_cents: float | None = None     # how much the pitch centre wavers (std, detrended)
    drift_cents: float | None = None          # net pitch drift across the note (+sharp / -flat)
    duration_ms: float | None = None          # note window length, for sustained-only stats
    loudness_db: float | None = None          # absolute median dBFS of the note window (<= 0)
    # How the player approached the note's pitch WITHIN it (a coaching cue, not a
    # grade): "scoop_up" / "scoop_down" (slid into/off the note), "land_flat_then_
    # correct" / "land_sharp_then_correct" (landed off, then fixed it), or "steady".
    # None when too short / weak / uncertain to judge. Classified in
    # ``analysis.classify_gesture`` from the FULL (untrimmed) note window; the grade
    # math is untouched. Chords/double stops are not classified (stay None).
    intonation_gesture: str | None = None
    # The pitch swing the gesture moved through (|onset−body| for an entry slide,
    # |tail−body| for a release fall), in cents — for the "≈30¢" hint in the popup.
    gesture_magnitude_cents: float | None = None
    # Robust attack-segment / body-segment median cents vs target. body_cents is the
    # settled centre the gesture is measured against; onset_cents is where it began.
    onset_cents: float | None = None
    body_cents: float | None = None


@dataclass
class NoteResult:
    """The graded outcome for a single expected note."""

    index: int
    pitch_name: str
    target_hz: float
    detected_hz: float | None    # None if nothing detected for this note
    cents_off: float | None      # signed: + sharp, - flat; None if no audio
    grade: str                   # "green" | "yellow" | "red" | "missing"
    timing_ms_off: float | None  # how early(-)/late(+) the note began
    # Detector confidence (0–1): frame-to-frame pitch agreement over the note's
    # graded window — how reliable this reading is (~1.0 for a cleanly tracked note,
    # lower when frames scatter across octaves/noise). None when nothing was detected
    # (and for chords, which are measured from the spectrum rather than per-frame).
    confidence: float | None = None
    # Per-pitch breakdown for a double stop / chord (empty for single notes). The
    # parent fields above summarise it: grade = weakest pitch, detected/cents = the
    # lowest sounding pitch.
    chord_notes: list[PitchResult] = field(default_factory=list)
    # Richer expressive metrics (vibrato/steadiness/dynamics). None until enriched.
    metrics: NoteMetrics | None = None
    # Expressive grading: sharp allowance applied (>0 only when expressive mode
    # actually excused real sharpness) + a label ("leading tone") for the report.
    expressive_bonus: float = 0.0
    expressive_role: str = ""
    # Where this note sits in the piece, in quarter-note beats from the top (mirrors
    # the score's ExpectedNote.beat_start). Lets the client place each graded result
    # on the rendered notation by absolute position — for the annotated sheet view.
    beat_start: float = 0.0
    duration_beats: float = 0.0
    # Printed measure number (mirrors ExpectedNote.measure).
    measure: int | None = None
    # Whole-octave offset of the played pitch from the target (0 = none, +1 = an
    # octave high, -1 an octave low). Annotate-only: the grade stays octave-invariant
    # (so a detector octave-slip never tanks a score), but a confident, clean octave
    # miss — wrong string/position landing an octave away — is surfaced separately so
    # a learner can see "right note, wrong octave". See scoring._octave_error.
    octave_off: int = 0


@dataclass
class ReportAnalysis:
    """Take-level qualitative analysis: tendencies, tone, and what to practise.

    Additive on top of the numeric scores. Generated by ``analysis.build_analysis``
    from the per-note results + metrics; surfaced as plain-language feedback.
    """

    detector_engine: str = "yin"           # which f0 engine produced the grades
    # Whether per-note ``confidence`` values are a true detector confidence (frame
    # pitch-agreement) rather than the old loudness proxy. Lets the client show the
    # Confidence stat only when it's meaningful — older servers omit this (the field
    # is absent in their JSON), so the client hides confidence until this server runs.
    confidence_calibrated: bool = True
    # Intonation tendency: signed mean cents bias (+ you play sharp, - you play flat).
    pitch_tendency_cents: float | None = None
    sharp_note_count: int = 0
    flat_note_count: int = 0
    # Timing tendency: signed mean ms off the beat (- you play early/rush, + late/drag).
    # None when too few notes were timed to say anything honest.
    timing_tendency_ms: float | None = None
    # Tone / steadiness: median within-note wobble across the take.
    steadiness_cents: float | None = None
    # Vibrato across sustained notes.
    vibrato_rate_hz: float | None = None
    vibrato_extent_cents: float | None = None
    vibrato_coverage: float | None = None  # fraction of sustained notes that had vibrato
    # Dynamics: spread between loudest and softest note (dB).
    dynamic_range_db: float | None = None
    # The indices of the notes most worth re-practising (worst first), with labels.
    weakest_notes: list[dict] = field(default_factory=list)
    # The measures most worth drilling (worst first): {measure, score, note_count}.
    weakest_measures: list[dict] = field(default_factory=list)
    # Take-level tally of intonation gestures, e.g. {"scoop_up": 4, "land_flat_then_
    # correct": 2} — drives the one-line recurrence cue. None when nothing classified.
    gesture_counts: dict[str, int] | None = None
    # Plain-language, actionable practice suggestions (ordered, most useful first).
    recommendations: list[str] = field(default_factory=list)


@dataclass
class PerformanceReport:
    overall_score: float         # 0 - 100
    pitch_score: float           # 0 - 100, intonation only
    rhythm_score: float | None = None   # 0 - 100, timing (None if not measured)
    notes: list[NoteResult] = field(default_factory=list)
    # Qualitative analysis (tendencies, tone, recommendations). None if not enriched.
    analysis: ReportAnalysis | None = None
    # The tempo per-note timing was MEASURED against: the metronome the player had
    # on a live take, else the fitted tempo. Distinct from tempo_bpm (what they
    # actually played) and score_bpm (what the page says). None on older servers.
    timing_bpm: float | None = None
    # Bad-take / low-coverage warnings ("clipping", "wrong piece?") — empty if fine.
    warnings: list[str] = field(default_factory=list)
    # Playback-cursor anchors (let the client sync a cursor to the played-back take):
    #   tempo_bpm      — the tempo grading actually used (fitted when auto_tempo).
    #   audio_offset_ms— leading silence trimmed from the FRONT of the recording,
    #                    i.e. where sound begins in the ORIGINAL file the client plays.
    # With these, cursor_beat(t) = (t - audio_offset_ms/1000) * tempo_bpm / 60.
    tempo_bpm: float | None = None
    audio_offset_ms: float | None = None
    # The score's INTENDED tempo (before onset-fitting), preserved so a consumer
    # can measure tempo ADHERENCE — how far the player's fitted pace drifted from
    # the marked one. Without this the fitted tempo absorbs a uniform rush/drag,
    # making it invisible. None when there is no meaningful score marking.
    score_bpm: float | None = None

    def to_json(self) -> str:
        return json.dumps(asdict(self), indent=2)
