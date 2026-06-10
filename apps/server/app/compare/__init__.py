"""Audio-to-audio comparison (Phase 5) + OMR audio cross-check.

Planned: extract chroma (and/or f0 via pyin/CREPE) from the user take and a
reference recording, align with DTW (librosa), and score per-segment deviation
along the warp path. The same alignment is reused in Phase 1 as an independent
OMR validation channel (score vs recording mismatches => likely OMR errors).

Currently a placeholder.
"""
