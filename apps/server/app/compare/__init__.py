"""Audio-to-audio comparison (Phase 5).

Extract chroma (and/or f0 via the pitch_detectors engine) from the user take and a
reference recording, align with DTW (librosa), and score per-segment deviation along the
warp path.
"""

from .dtw_compare import ComparisonReport, SegmentScore, compare_recordings

__all__ = ["ComparisonReport", "SegmentScore", "compare_recordings"]
