"""Score-based scoring engine (Phase 4).

MusicXML + a recording -> a pitch-accuracy PerformanceReport. Adapted from
https://github.com/29ken/main-tentacles (contract + score/audio/scoring split).

Stages:
  score_pipeline  -> ExpectedNote[]   (music21)
  audio_pipeline  -> PitchPoint[]     (librosa pYIN, vibrato/octave handling)
  scoring         -> PerformanceReport (onset-anchored alignment + cents grading)
"""

from .audio_pipeline import analyze_audio, detect_onsets
from .contract import ExpectedNote, NoteResult, PerformanceReport, PitchPoint
from .score_pipeline import get_tempo_bpm, parse_score
from .scoring import build_report, cents_between, effective_abs_cents

__all__ = [
    "analyze_audio",
    "detect_onsets",
    "ExpectedNote",
    "NoteResult",
    "PerformanceReport",
    "PitchPoint",
    "get_tempo_bpm",
    "parse_score",
    "build_report",
    "cents_between",
    "effective_abs_cents",
]
