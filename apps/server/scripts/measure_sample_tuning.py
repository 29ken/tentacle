"""Measure the tuning error of every Listen-preview sample (see app/audio/samples/).

The FluidR3 mp3 renders are not reliably in tune — some sit 10–20 cents off nominal, and
the error differs per sample, so octaves (same letter name, both played at rate 1) sounded
audibly sour in the Listen preview. The client corrects each sample by a baked table
(TUNE_CENTS in apps/app/src/live/sampler.ts); this script produces that table. Rerun it
whenever the sample files change and paste the printed TS lines into sampler.ts.

    cd apps/server && ./.venv/bin/python scripts/measure_sample_tuning.py

Method: for partials k = 1..6, find the exact frequency of the strongest spectral peak
within ±70 cents of k×nominal (a fine-grained windowed DFT — verified exact to ±0.25c on
synthetic tones, including vibrato, unlike period estimators such as pyin which read
inharmonic tones a few cents sharp). The sample's tuning error is the magnitude-weighted
mean offset across its partials, in two 1.6 s windows: the number that minimizes audible
beating against other notes, and a good stand-in for perceived pitch. A single fundamental
measurement would NOT do: the piano's partial lattice sits progressively sharp of its
fundamental (inharmonicity — C7's 2nd partial reads ~+31c), and the violin renders carry
vibrato and per-partial scatter that only an energy-weighted long-window average centers.
"""

from __future__ import annotations

import glob
import os
import re

import librosa
import numpy as np

SAMPLES = os.path.join(os.path.dirname(__file__), "..", "app", "audio", "samples")


def nominal_hz(name: str) -> float:
    m = re.match(r"^([A-G])(b|#)?(-?\d)$", name)
    if not m:
        raise ValueError(f"not a note name: {name}")
    step = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}[m.group(1)]
    alter = -1 if m.group(2) == "b" else (1 if m.group(2) == "#" else 0)
    midi = (int(m.group(3)) + 1) * 12 + step + alter
    return 440 * 2 ** ((midi - 69) / 12)


def peak_offset(seg: np.ndarray, sr: float, f: float) -> tuple[float, float, bool]:
    """(cents offset, magnitude, hit-window-edge) of the strongest bin within ±70c of f."""
    idx = np.arange(len(seg))
    cents = np.arange(-70, 70.5, 0.5)
    freqs = f * 2 ** (cents / 1200)
    x = seg * np.hanning(len(seg))
    mags = np.abs([np.dot(x, np.exp(-2j * np.pi * ff / sr * idx)) for ff in freqs])
    i = int(np.argmax(mags))
    return float(cents[i]), float(mags[i]), i in (0, len(mags) - 1)


def measure(path: str, hz0: float) -> float | None:
    y, sr = librosa.load(path, sr=None, mono=True)
    nyq = sr / 2 * 0.9
    rows: list[tuple[float, float]] = []  # (cents, magnitude)
    for start_s in (0.10, 0.85):  # two windows: guards against drift within the note
        a = int(start_s * sr)
        seg = y[a : a + int(1.6 * sr)].astype(np.float64)
        for k in range(1, 7):
            if k * hz0 > nyq:
                break
            c, m, edge = peak_offset(seg, sr, k * hz0)
            if not edge:  # an edge hit means the peak is off-window — not this partial
                rows.append((c, m))
    if not rows:
        return None
    mmax = max(m for _, m in rows)
    used = [(c, m) for c, m in rows if m > 0.02 * mmax]  # drop buried/absent partials
    return sum(c * m for c, m in used) / sum(m for c, m in used)


def main() -> None:
    for inst in sorted(os.listdir(SAMPLES)):
        d = os.path.join(SAMPLES, inst)
        if not os.path.isdir(d):
            continue
        files = sorted(glob.glob(os.path.join(d, "*.mp3")), key=lambda p: nominal_hz(os.path.splitext(os.path.basename(p))[0]))
        entries = []
        for f in files:
            name = os.path.splitext(os.path.basename(f))[0]
            corr = measure(f, nominal_hz(name))
            if corr is None:
                print(f"  {name}: NO USABLE PARTIALS — leave it out of the table")
                continue
            entries.append(f"{name}: {round(corr, 1)}")
        print(f"{inst}: {{ " + ", ".join(entries) + " },")


if __name__ == "__main__":
    main()
