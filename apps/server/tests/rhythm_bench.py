"""Frame-accurate ground truth for the RHYTHM detectors (onsets + tempo fit).

The pitch bench (``bench_eval`` + ``synth``) grades f0; this grades the other half
of the analysis: WHERE notes begin (``audio_pipeline.detect_onsets``) and HOW FAST
the player went (``scoring.fit_tempo_from_onsets``). Both feed ``align_notes``, so a
bad onset set or a wrong tempo silently mis-grades every note's timing.

Ground truth comes for free from the synthesiser: a take is built from a known list
of note durations, so the true onset of note *i* is just the cumulative duration
before it (a rest contributes time but no onset). For tempo we synthesise pieces at
a KNOWN bpm from a beat grid, so the fitted tempo can be checked against truth.

Metrics:
  * onset precision / recall / F1 at a ±tolerance (50 ms is the MIR standard).
  * onset timing error — median |detected − true| on matched onsets.
  * tempo error — |fitted bpm − true bpm| as a percentage.

We grade through the SAME entry points the pipeline uses (silence-trim then
``librosa.onset.onset_detect``), so the numbers reflect shipped behaviour.
"""

from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

from app.scoring.audio_pipeline import SILENCE_TOP_DB
from tests.synth import Bench, Note, note_hz, synth


def true_onsets_ms(bench: Bench) -> list[float]:
    """True onset time (ms) of every non-rest note, relative to sample 0.

    The synth lays notes end to end, so onset(i) = sum of durations before it. A
    rest advances the clock but starts no note.
    """
    t = 0.0
    onsets: list[float] = []
    for n in bench.notes:
        if n.hz > 0:
            onsets.append(t * 1000.0)
        t += n.dur_s
    return onsets


def trim_offset_ms(bench: Bench) -> float:
    """Milliseconds the pipeline's silence-trim removes from the front, so true
    onsets (relative to sample 0) can be compared to detected onsets (relative to
    the trimmed zero point that ``detect_onsets`` reports against)."""
    _, idx = librosa.effects.trim(bench.y, top_db=SILENCE_TOP_DB)
    return float(idx[0]) / bench.sr * 1000.0


def match_onsets(true_ms: list[float], det_ms: list[float], tol_ms: float = 50.0):
    """Greedy nearest-match of detected onsets to true onsets within tol.

    Returns (true_positives, matched_abs_errors). Each detected onset matches at
    most one true onset and vice versa (greedy by ascending distance), the standard
    onset-F1 matching.
    """
    true = sorted(true_ms)
    det = sorted(det_ms)
    used = [False] * len(det)
    tp = 0
    errs: list[float] = []
    for to in true:
        best, best_d = -1, tol_ms + 1.0
        for i, d in enumerate(det):
            if used[i]:
                continue
            dist = abs(d - to)
            if dist < best_d:
                best_d, best = dist, i
        if best >= 0 and best_d <= tol_ms:
            used[best] = True
            tp += 1
            errs.append(best_d)
    return tp, errs


def eval_onsets(true_ms: list[float], det_ms: list[float], tol_ms: float = 50.0) -> dict:
    tp, errs = match_onsets(true_ms, det_ms, tol_ms)
    fp = len(det_ms) - tp
    fn = len(true_ms) - tp
    precision = tp / (tp + fp) if (tp + fp) else 0.0
    recall = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = 2 * precision * recall / (precision + recall) if (precision + recall) else 0.0
    return {
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "med_err_ms": float(np.median(errs)) if errs else float("nan"),
        "n_true": len(true_ms),
        "n_det": len(det_ms),
    }


# --- tempo-fit ground truth -------------------------------------------------
# Pieces with a known beat grid, rendered at a known bpm, so fit_tempo_from_onsets
# can be checked. (beat_start, beat_dur) pairs; rests use hz<=0.

@dataclass
class TempoPiece:
    name: str
    bench: Bench
    beats: list[float]      # beat_start of each note (for ExpectedNote-like grid)
    durs: list[float]       # duration in beats
    rests: list[bool]
    true_bpm: float
    score_bpm: float        # the (possibly wrong) tempo marking handed to the fitter


def _rhythm_pattern(pattern_beats: list[float], pitches: list[str], bpm: float,
                    *, name: str, sr: int = 44100, seed: int = 0,
                    score_bpm: float | None = None, note_kw: dict | None = None,
                    **synth_kw) -> TempoPiece:
    """Render a melody whose notes have the given beat-durations at ``bpm``.

    pattern_beats[i] is note i's length IN BEATS; pitches[i] its name (or "R" for a
    rest). The audio is synthesised at the real seconds implied by bpm, and the beat
    grid is recorded so fit_tempo_from_onsets can be graded against ``bpm``. Extra
    per-note synthesis options (e.g. vibrato) go in ``note_kw`` and apply to every
    sounding note.
    """
    spb = 60.0 / bpm
    note_kw = note_kw or {}
    notes: list[Note] = []
    beats: list[float] = []
    durs: list[float] = []
    rests: list[bool] = []
    cursor = 0.0
    for db, p in zip(pattern_beats, pitches):
        beats.append(cursor)
        durs.append(db)
        is_rest = p == "R"
        rests.append(is_rest)
        if is_rest:
            notes.append(Note(hz=0.0, dur_s=db * spb))
        else:
            notes.append(Note(hz=note_hz(p), dur_s=db * spb, **note_kw))
        cursor += db
    bench = synth(notes, name=name, sr=sr, seed=seed, **synth_kw)
    return TempoPiece(name=name, bench=bench, beats=beats, durs=durs, rests=rests,
                      true_bpm=bpm, score_bpm=score_bpm if score_bpm is not None else bpm)


def tempo_pieces() -> list[TempoPiece]:
    """A battery of pieces at known tempi, including cases where the score marking
    is wrong/absent (the fitter must recover the real tempo anyway)."""
    maj = ["G4", "A4", "B4", "C5", "D5", "E5", "F#5", "G5"]
    pieces: list[TempoPiece] = []

    # Steady quarter notes at the marked tempo (the easy case).
    pieces.append(_rhythm_pattern([1.0] * 8, maj, 100.0, name="quarters_100", seed=1))
    # Mixed note values (quarters, eighths, a half) — realistic rhythm.
    mixed_b = [1, 0.5, 0.5, 1, 0.5, 0.5, 2, 1, 0.5, 0.5, 1, 1]
    mixed_p = ["G4", "A4", "B4", "C5", "D5", "E5", "F#5", "G4", "A4", "B4", "C5", "D5"]
    pieces.append(_rhythm_pattern(mixed_b, mixed_p, 120.0, name="mixed_120", seed=2))
    # Faster, with eighth-note runs.
    pieces.append(_rhythm_pattern([0.5] * 16, (maj + maj)[:16], 144.0, name="eighths_144", seed=3))
    # Score marking is 2x too fast (common default-tempo bug): fitter must halve it.
    pieces.append(_rhythm_pattern([1.0] * 8, maj, 80.0, name="wrongmark_2x", seed=4, score_bpm=160.0))
    # Score marking absent → handed a generic 120 default; true tempo is 92.
    pieces.append(_rhythm_pattern(mixed_b, mixed_p, 92.0, name="nomark_92", seed=5, score_bpm=120.0))
    # Rests inside the line (onsets must still pin the grid).
    rest_b = [1, 1, 1, 1, 1, 1, 1, 1]
    rest_p = ["G4", "A4", "R", "C5", "D5", "R", "F#5", "G5"]
    pieces.append(_rhythm_pattern(rest_b, rest_p, 108.0, name="with_rests_108", seed=6))
    # Slowish with vibrato (vibrato must not spawn spurious onsets that drag tempo).
    pieces.append(_rhythm_pattern([1.0] * 6, ["D5", "E5", "F#5", "G5", "A5", "D5"], 76.0,
                                  name="vibrato_76", seed=7,
                                  note_kw={"vibrato_hz": 5.5, "vibrato_cents": 35.0}))
    return pieces
