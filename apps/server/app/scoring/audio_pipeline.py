"""Audio pipeline (Phase 4/5): recording -> list[PitchPoint], vibrato removed.

The "what was actually played" half. Pure librosa/numpy; never touches MusicXML.
Adapted from https://github.com/29ken/main-tentacles (engine/audio_pipeline.py).

Uses librosa pYIN (installs everywhere, runs on CPU). Swapping to CREPE later
changes ONLY detect_pitch() — nothing downstream. The same alignment is reused
in Phase 5 (audio-to-audio comparison vs a reference recording).

Run standalone:  python -m app.scoring.audio_pipeline path/to/take.wav
"""

from __future__ import annotations

import librosa
import numpy as np

from .contract import PitchPoint

# How often we measure pitch. 10 ms steps = 100 measurements per second.
HOP_MS = 10
CONFIDENCE_FLOOR = 0.5   # ignore measurements we are not at least this sure of
# Anything quieter than this many dB below the loudest moment counts as silence
# and gets trimmed off the front and back of the recording.
SILENCE_TOP_DB = 30
# How far from the local register a frame must be before we treat it as an
# octave error. ~1.9x leaves real melodic leaps (even a major 7th, ~1.89x)
# untouched but folds a true octave jump (2.0x) back into place.
OCTAVE_FOLD_RATIO = 1.9


def detect_pitch(y: np.ndarray, sr: int):
    """Return (frequencies_hz, confidences, hop_seconds).

    THIS is the only function to change when upgrading to CREPE. Currently pYIN.
    """
    hop_length = int(sr * HOP_MS / 1000)
    f0, _voiced_flag, voiced_prob = librosa.pyin(
        y,
        sr=sr,
        fmin=float(librosa.note_to_hz("C2")),
        fmax=float(librosa.note_to_hz("C7")),
        hop_length=hop_length,
        resolution=0.05,  # ~5-cent pitch resolution
    )
    hop_seconds = hop_length / sr
    freqs = np.nan_to_num(f0, nan=0.0)        # pYIN returns NaN where unvoiced
    confs = np.nan_to_num(voiced_prob, nan=0.0)
    return freqs, confs, hop_seconds


def smooth_vibrato(freqs: np.ndarray, window: int = 15) -> np.ndarray:
    """Rolling median of the pitch contour: keeps the center, removes the wobble.

    Median (not mean) so vibrato peaks don't drag the center, and it never
    invents fake in-between pitches at note boundaries.
    """
    if window % 2 == 0:
        window += 1
    half = window // 2
    out = np.copy(freqs)
    for i in range(len(freqs)):
        lo = max(0, i - half)
        hi = min(len(freqs), i + half + 1)
        segment = freqs[lo:hi]
        nonzero = segment[segment > 0]
        if len(nonzero) > 0:
            out[i] = np.median(nonzero)
    return out


def fix_octave_jumps(freqs: np.ndarray, window: int = 15) -> np.ndarray:
    """Fold stray octave-jumped frames back into the local register.

    Each frame is compared to the median of its neighbours (the local "true
    register") and halved/doubled until within a tritone of it. Fixes short
    octave glitches at onsets/bow noise. It cannot fix a note detected entirely
    in the wrong octave (no correct neighbours to anchor to) — the score-based
    fix in scoring.snap_to_octave handles that case.
    """
    if window % 2 == 0:
        window += 1
    half = window // 2
    out = np.copy(freqs)
    n = len(freqs)
    for i in range(n):
        f = freqs[i]
        if f <= 0:
            continue
        lo = max(0, i - half)
        hi = min(n, i + half + 1)
        pool = freqs[lo:hi]
        pool = pool[pool > 0]
        if len(pool) == 0:
            continue
        ref = float(np.median(pool))
        while f > ref * OCTAVE_FOLD_RATIO:
            f /= 2.0
        while f < ref / OCTAVE_FOLD_RATIO:
            f *= 2.0
        out[i] = f
    return out


def analyze_audio(wav_path: str) -> list[PitchPoint]:
    """Full audio pipeline: load -> trim silence -> detect -> de-octave -> smooth."""
    y, sr = librosa.load(wav_path, sr=None, mono=True)
    # Trim leading/trailing silence so the first real note sits at time 0.
    y, _ = librosa.effects.trim(y, top_db=SILENCE_TOP_DB)

    freqs, confs, hop_seconds = detect_pitch(y, sr)
    freqs = fix_octave_jumps(freqs)
    freqs = smooth_vibrato(freqs)

    points: list[PitchPoint] = []
    for i, (hz, conf) in enumerate(zip(freqs, confs)):
        if hz > 0 and conf >= CONFIDENCE_FLOOR:
            points.append(
                PitchPoint(
                    timestamp_ms=int(i * hop_seconds * 1000),
                    detected_hz=round(float(hz), 3),
                    confidence=round(float(conf), 3),
                )
            )
    return points


def detect_onsets(wav_path: str) -> list[float]:
    """Times (ms) where notes actually begin, sharing analyze_audio's zero point."""
    y, sr = librosa.load(wav_path, sr=None, mono=True)
    y, _ = librosa.effects.trim(y, top_db=SILENCE_TOP_DB)
    onset_frames = librosa.onset.onset_detect(y=y, sr=sr, backtrack=True)
    onset_times = librosa.frames_to_time(onset_frames, sr=sr)
    return [float(t * 1000.0) for t in onset_times]


if __name__ == "__main__":
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else "samples/twinkle.wav"
    pts = analyze_audio(path)
    print(f"Detected {len(pts)} pitch points (showing every 20th):\n")
    for p in pts[::20]:
        print(f"  t={p.timestamp_ms:6} ms   {p.detected_hz:8.2f} Hz   conf {p.confidence}")
