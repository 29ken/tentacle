"""Audio-to-audio comparison (Phase 5) + OMR audio cross-check.

Extract chroma (and/or f0 via the pitch_detectors engine) from the user take and a
reference recording, align with DTW (librosa), and score per-segment deviation along the
warp path. The same alignment is reused in Phase 1 as an independent OMR
validation channel (score vs recording mismatches => likely OMR errors).
"""

from .dtw_compare import ComparisonReport, SegmentScore, compare_recordings

__all__ = ["ComparisonReport", "SegmentScore", "compare_recordings"]
