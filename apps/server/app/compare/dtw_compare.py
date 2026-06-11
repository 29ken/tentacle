"""Audio-to-audio comparison (Phase 5): "play against a pro".

Align a user's take to a reference recording with DTW over chroma features, then
score how closely they match — overall and per segment — and where the user ran
ahead of or behind the reference. No score / MusicXML needed: this works straight
from two audio files, so it covers pieces that aren't transcribed.

Pure librosa/numpy (chroma + ``librosa.sequence.dtw``); reuses the scoring audio
pipeline's silence-trim so both takes share a zero point. The same alignment is
the seed for the Phase-1 OMR audio cross-check (score-vs-recording mismatches =>
likely OMR errors).

Run standalone:  python -m app.compare.dtw_compare take.wav reference.wav
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field

import librosa
import numpy as np

from ..scoring.audio_pipeline import load_trimmed

# Chroma frame hop. 23 ms at 22.05 kHz (hop 512) is librosa's default and a good
# resolution/cost trade-off for DTW over a few minutes of audio.
HOP_LENGTH = 512
# How many segments to break the reference into for the per-section breakdown.
DEFAULT_SEGMENTS = 12
# Chroma cosine distance (0 identical .. 1 orthogonal) mapped to a 0..100 score:
# distances at/above this read as "no resemblance".
DISTANCE_ZERO_SCORE = 0.6


@dataclass
class SegmentScore:
    """How one slice of the reference timeline matched the user's take."""

    index: int
    start_ref_s: float
    end_ref_s: float
    similarity: float            # 0 - 100, harmonic match along the warp path
    timing_offset_s: float       # +ve => user lagged the reference here, -ve => rushed
    grade: str                   # "green" | "yellow" | "red"


@dataclass
class ComparisonReport:
    overall_score: float          # 0 - 100 overall harmonic similarity
    duration_user_s: float
    duration_ref_s: float
    tempo_ratio: float            # user_duration / ref_duration (>1 => user slower overall)
    mean_timing_offset_s: float   # average lead/lag across the piece
    segments: list[SegmentScore] = field(default_factory=list)
    recommendations: list[str] = field(default_factory=list)

    def to_json(self) -> str:
        return json.dumps(asdict(self), indent=2)


def _chroma(y: np.ndarray, sr: int) -> tuple[np.ndarray, float]:
    """L2-normalised CQT chroma (12 x frames) + seconds-per-frame."""
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=HOP_LENGTH)
    # Normalise each frame so DTW's cosine distance ignores loudness.
    norm = np.linalg.norm(chroma, axis=0, keepdims=True)
    chroma = chroma / (norm + 1e-9)
    sec_per_frame = HOP_LENGTH / sr
    return chroma, sec_per_frame


def _distance_to_score(dist: float) -> float:
    """Cosine distance (0..~1) -> 0..100 similarity, clamped."""
    return float(max(0.0, min(100.0, 100.0 * (1.0 - dist / DISTANCE_ZERO_SCORE))))


def _grade(score: float) -> str:
    if score >= 80.0:
        return "green"
    if score >= 55.0:
        return "yellow"
    return "red"


def compare_recordings(
    user_wav: str,
    reference_wav: str,
    segments: int = DEFAULT_SEGMENTS,
) -> ComparisonReport:
    """Align take to reference (DTW over chroma) and score the match per segment."""
    yu, sru = load_trimmed(user_wav)
    yr, srr = load_trimmed(reference_wav)

    cu, spf_u = _chroma(yu, sru)
    cr, spf_r = _chroma(yr, srr)
    dur_user = cu.shape[1] * spf_u
    dur_ref = cr.shape[1] * spf_r

    # DTW: cosine cost matrix between reference (X) and user (Y) chroma frames.
    # wp is the warp path, reference-frame -> user-frame, returned end -> start.
    cost, wp = librosa.sequence.dtw(X=cr, Y=cu, metric="cosine")
    wp = wp[::-1]  # chronological order

    ref_frames = wp[:, 0]
    user_frames = wp[:, 1]
    # Per-aligned-pair harmonic distance + the lead/lag in seconds at that point.
    dists = np.array([float(librosa_cosine(cr[:, rf], cu[:, uf])) for rf, uf in wp])
    timing = user_frames * spf_u - ref_frames * spf_r

    overall = round(_distance_to_score(float(np.mean(dists))), 1)
    mean_off = round(float(np.mean(timing)), 3)
    tempo_ratio = round(dur_user / dur_ref, 3) if dur_ref > 0 else 1.0

    seg_scores: list[SegmentScore] = []
    n_seg = max(1, segments)
    ref_total = cr.shape[1]
    bounds = np.linspace(0, ref_total, n_seg + 1).astype(int)
    for i in range(n_seg):
        lo, hi = bounds[i], bounds[i + 1]
        if hi <= lo:
            continue
        mask = (ref_frames >= lo) & (ref_frames < hi)
        if not np.any(mask):
            continue
        seg_score = round(_distance_to_score(float(np.mean(dists[mask]))), 1)
        seg_off = round(float(np.mean(timing[mask])), 3)
        seg_scores.append(
            SegmentScore(
                index=i,
                start_ref_s=round(lo * spf_r, 2),
                end_ref_s=round(hi * spf_r, 2),
                similarity=seg_score,
                timing_offset_s=seg_off,
                grade=_grade(seg_score),
            )
        )

    return ComparisonReport(
        overall_score=overall,
        duration_user_s=round(dur_user, 2),
        duration_ref_s=round(dur_ref, 2),
        tempo_ratio=tempo_ratio,
        mean_timing_offset_s=mean_off,
        segments=seg_scores,
        recommendations=_recommendations(overall, tempo_ratio, seg_scores),
    )


def librosa_cosine(a: np.ndarray, b: np.ndarray) -> float:
    """Cosine DISTANCE between two chroma vectors (0 identical .. 1 orthogonal)."""
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na == 0.0 or nb == 0.0:
        return 1.0
    return 1.0 - float(np.dot(a, b)) / (na * nb)


def _recommendations(overall: float, tempo_ratio: float, segs: list[SegmentScore]) -> list[str]:
    recs: list[str] = []
    if tempo_ratio > 1.08:
        recs.append(
            f"Your take ran ~{(tempo_ratio - 1) * 100:.0f}% slower than the reference overall — "
            f"try matching the pro's pace."
        )
    elif tempo_ratio < 0.92:
        recs.append(
            f"Your take ran ~{(1 - tempo_ratio) * 100:.0f}% faster than the reference overall — "
            f"ease back toward the pro's pace."
        )

    weak = [s for s in segs if s.grade == "red"]
    if weak:
        spans = ", ".join(f"{s.start_ref_s:.0f}–{s.end_ref_s:.0f}s" for s in weak[:3])
        recs.append(f"Weakest match around {spans} — focus practice on those sections.")

    drifters = [s for s in segs if abs(s.timing_offset_s) > 0.25]
    if len(drifters) >= 2:
        recs.append("Your timing drifts against the reference — play along with it to lock in.")

    if overall >= 85 and not recs:
        recs.append("Excellent match to the reference — phrasing and timing both close. Great work.")
    elif not recs:
        recs.append("Solid overall match. Tighten the yellow sections to close the gap.")
    return recs


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 3:
        print("usage: python -m app.compare.dtw_compare take.wav reference.wav")
        raise SystemExit(2)
    rep = compare_recordings(sys.argv[1], sys.argv[2])
    print(rep.to_json())
