"""Scoring data contract (Phase 4 — score-based scoring).

Adapted from the intonation engine in https://github.com/29ken/main-tentacles
(the "data contract" idea and shapes are from that project). It defines the
exact shapes that flow between the two halves of the scoring engine:

    score pipeline  (MusicXML)   -> list[ExpectedNote]   ("what should be played")
    audio pipeline  (recording)  -> list[PitchPoint]     ("what was played")
    alignment + scoring          -> PerformanceReport

These are intentionally distinct from `app.omr.musicxml.NoteEvent` (which serves
OMR/validators/accuracy). Scoring wants target_hz + beats directly; OMR wants
MIDI + quarterLengths. Keeping them separate avoids coupling the two subsystems.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field


@dataclass
class ExpectedNote:
    """One note (or rest) the score says should be played."""

    index: int
    pitch_name: str        # e.g. "A4", "C#5", or "rest"
    target_hz: float       # ideal frequency at A4=440 (0.0 for a rest)
    beat_start: float      # beats from the top of the piece
    duration_beats: float
    is_rest: bool = False


@dataclass
class PitchPoint:
    """One pitch measurement from the recording."""

    timestamp_ms: int
    detected_hz: float
    confidence: float      # 0.0 - 1.0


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


@dataclass
class PerformanceReport:
    overall_score: float         # 0 - 100
    pitch_score: float           # 0 - 100, intonation only
    rhythm_score: float | None = None   # 0 - 100, timing (None if not measured)
    notes: list[NoteResult] = field(default_factory=list)

    def to_json(self) -> str:
        return json.dumps(asdict(self), indent=2)
