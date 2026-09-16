"""Score-based scoring engine (Phase 4).

MusicXML + a recording -> a pitch-accuracy PerformanceReport. Adapted from
https://github.com/29ken/main-tentacles (contract + score/audio/scoring split).

Stages:
  score_pipeline  -> ExpectedNote[]   (music21)
  audio_pipeline  -> PitchPoint[]     (librosa pYIN, vibrato/octave handling)
  scoring         -> PerformanceReport (onset-anchored alignment + cents grading)
"""

from .analysis import attach_note_metrics, build_analysis
from .audio_pipeline import (
    ChordAnalyzer,
    analyze_audio,
    analyze_audio_tracks,
    audio_duration,
    audio_quality,
    clear_decoded_audio_cache,
    detect_onsets,
    leading_silence_ms,
    write_lead_trimmed,
)
from .contract import (
    ExpectedNote,
    NoteMetrics,
    NoteResult,
    PerformanceReport,
    PitchPoint,
    PitchResult,
    ReportAnalysis,
)
from .pitch_detectors import active_engine, selected_engine
from .score_pipeline import (
    clear_parsed_score_cache,
    forget_parsed_score,
    get_meter,
    get_repeat_segments,
    get_tempo_bpm,
    get_tempo_map,
    get_title,
    list_parts,
    parse_score,
    solo_part_index,
)
from .scoring import (
    bands_for_level,
    build_report,
    cents_between,
    clear_pitch_warp_cache,
    effective_abs_cents,
    fit_tempo_from_onsets,
    infer_tempo_bpm,
)

__all__ = [
    "analyze_audio",
    "analyze_audio_tracks",
    "audio_duration",
    "audio_quality",
    "ChordAnalyzer",
    "clear_decoded_audio_cache",
    "clear_parsed_score_cache",
    "forget_parsed_score",
    "clear_pitch_warp_cache",
    "detect_onsets",
    "leading_silence_ms",
    "write_lead_trimmed",
    "fit_tempo_from_onsets",
    "infer_tempo_bpm",
    "ExpectedNote",
    "NoteMetrics",
    "NoteResult",
    "PerformanceReport",
    "PitchPoint",
    "PitchResult",
    "ReportAnalysis",
    "get_meter",
    "get_repeat_segments",
    "get_tempo_bpm",
    "get_tempo_map",
    "get_title",
    "list_parts",
    "parse_score",
    "solo_part_index",
    "build_report",
    "bands_for_level",
    "build_analysis",
    "attach_note_metrics",
    "active_engine",
    "selected_engine",
    "cents_between",
    "effective_abs_cents",
]
