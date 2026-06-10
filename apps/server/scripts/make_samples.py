"""Generate a demo recording of a library score, with deliberate errors.

Adapted from https://github.com/29ken/main-tentacles (make_samples.py). Writes a
synthetic "performance" so you can exercise /analyze without a real instrument.

    python scripts/make_samples.py          # -> samples/twinkle.wav

The recording plays one note sharp, one flat, and adds vibrato to the last note,
so the engine has something non-trivial to grade.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.scoring import get_tempo_bpm, parse_score  # noqa: E402

SR = 22050
SCORES = Path(__file__).resolve().parent.parent / "scores"
OUT = Path(__file__).resolve().parent.parent / "samples"


def main(score_id: str = "twinkle") -> None:
    path = SCORES / f"{score_id}.musicxml"
    bpm = get_tempo_bpm(str(path))
    expected = [n for n in parse_score(str(path)) if not n.is_rest]

    # Deliberate errors: note 2 sharp (+30c), note 4 flat (-15c), last has vibrato.
    cent_errors = {2: 30.0, 4: -15.0}
    vibrato_on = {len(expected) - 1}

    spb = 60.0 / bpm
    chunks = []
    for i, n in enumerate(expected):
        ns = int(n.duration_beats * spb * SR)
        t = np.arange(ns) / SR
        base = n.target_hz * (2 ** (cent_errors.get(i, 0.0) / 1200.0))
        if i in vibrato_on:
            depth = 2 ** (20 / 1200.0) - 1  # +/-20 cents, 5 Hz
            inst = base * (1 + depth * np.sin(2 * np.pi * 5 * t))
            wave = np.sin(2 * np.pi * np.cumsum(inst) / SR)
        else:
            wave = np.sin(2 * np.pi * base * t)
        wave += 0.3 * np.sin(2 * np.pi * 2 * base * t) + 0.15 * np.sin(2 * np.pi * 3 * base * t)
        env = np.ones(ns)
        fade = int(0.01 * SR)
        if ns > 2 * fade:
            env[:fade] = np.linspace(0, 1, fade)
            env[-fade:] = np.linspace(1, 0, fade)
        chunks.append(wave * env * 0.3)

    audio = np.concatenate(chunks).astype(np.float32)
    OUT.mkdir(parents=True, exist_ok=True)
    out_path = OUT / f"{score_id}.wav"
    sf.write(str(out_path), audio, SR)
    print(f"Wrote {out_path} ({len(audio) / SR:.1f}s)")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "twinkle")
