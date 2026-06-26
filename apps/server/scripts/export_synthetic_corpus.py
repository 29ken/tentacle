"""Export the synthetic eval corpus to disk as matching WAV + MusicXML pairs.

The benches (tests/synth.py, scripts/eval_polyphony_*.py) generate their audio on the
fly. This freezes a labelled copy to ``samples_synthetic/`` so every synthetic recording
has a companion score on disk — the same .wav/.musicxml pairing convention as the REAL
recordings in ``samples/`` — for future audits, regression fixtures, and demos.

Two corpora, kept strictly apart:
  * samples/            — REAL violin recordings (yours; gitignored, never generated).
  * samples_synthetic/  — machine-generated (this script; fully reproducible).

Run from apps/server:
    python scripts/export_synthetic_corpus.py

Categories written:
  double_stops/  the 8 canonical double-stop / rolled-chord cases (tests.synth)
  intervals/     one clean two-note example per interval class, unison..octave
  chords/        3-4 note rolled string chords (G/D major, open-4, C-major-4)
  mono/          the 15 monophonic condition benches (scales, vibrato, noise, …)
Each folder gets <name>.wav + <name>.musicxml; a manifest.json indexes everything.

MusicXML carries the PITCHES (the score-informed prior); rhythm is approximate
(rendered at 60 bpm, quantised) — the audio is ground truth for timing.
"""

from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tests.synth import _harmonic_gains, all_benches, double_stop_cases, note_hz  # noqa: E402

SR = 44100
OUT = Path(__file__).resolve().parents[1] / "samples_synthetic"

INTERVALS = [
    ("unison", 0), ("minor2", 1), ("major2", 2), ("minor3", 3), ("major3", 4),
    ("perfect4", 5), ("tritone", 6), ("perfect5", 7), ("minor6", 8), ("major6", 9),
    ("minor7", 10), ("major7", 11), ("octave", 12),
]
CHORDS = [
    ("g_major_G3D4B4", ["G3", "D4", "B4"], 0.06),
    ("d_major_D4A4Fs5", ["D4", "A4", "F#5"], 0.06),
    ("open4_G3D4A4E5", ["G3", "D4", "A4", "E5"], 0.05),
    ("cmaj4_C4E4G4C5", ["C4", "E4", "G4", "C5"], 0.05),
]


def hz_to_name(hz: float) -> str:
    """Nearest equal-tempered note name (A4=440), music21-style (e.g. 'F#4')."""
    midi = int(round(69 + 12 * math.log2(hz / 440.0)))
    pcs = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    return f"{pcs[midi % 12]}{midi // 12 - 1}"


def synth_voices(voice_hzs, *, dur=1.4, roll=0.0, seed=0) -> np.ndarray:
    """Additive violin-ish harmonics for each voice (low->high), optionally rolled."""
    rng = np.random.default_rng(abs(int(seed)))
    ns = int(dur * SR)
    mix = np.zeros(ns)
    for k, hz in enumerate(voice_hzs):
        start = int(k * roll * SR)
        t = np.arange(ns - start) / SR
        gains = _harmonic_gains(14, False, rng)
        w = sum(g * np.sin((i + 1) * 2 * np.pi * hz * t)
                for i, g in enumerate(gains) if (i + 1) * hz < 0.5 * SR)
        env = np.ones(len(t))
        atk = min(int(0.02 * SR), len(t) // 4)
        env[:atk] = np.linspace(0, 1, atk)
        mix[start:start + len(t)] += w * env
    mix += 0.005 * rng.standard_normal(ns)
    return (mix / (np.max(np.abs(mix)) or 1.0) * 0.5).astype(np.float32)


def _quantize_ql(dur_s: float) -> float:
    return max(0.25, round(dur_s * 4) / 4)  # 60 bpm: 1 quarter = 1 s, snap to 16ths


def write_chord_xml(path: Path, hzs, ql: float = 4.0) -> None:
    from music21 import chord as m21chord, stream, tempo

    s = stream.Score()
    p = stream.Part()
    p.append(tempo.MetronomeMark(number=60))
    c = m21chord.Chord([hz_to_name(h) for h in hzs])
    c.quarterLength = ql
    p.append(c)
    s.append(p)
    s.write("musicxml", fp=str(path))


def write_seq_xml(path: Path, notes) -> None:
    from music21 import note as m21note, stream, tempo

    s = stream.Score()
    p = stream.Part()
    p.append(tempo.MetronomeMark(number=60))
    for hz, dur in notes:
        el = m21note.Rest() if hz <= 0 else m21note.Note(hz_to_name(hz))
        el.quarterLength = _quantize_ql(dur)
        p.append(el)
    s.append(p)
    s.write("musicxml", fp=str(path))


def main() -> int:
    manifest: list[dict] = []
    for sub in ("double_stops", "intervals", "chords", "mono"):
        (OUT / sub).mkdir(parents=True, exist_ok=True)

    # 1. double stops / rolled chords (the canonical polyphony cases)
    for case in double_stop_cases():
        name = case["name"]
        wav = OUT / "double_stops" / f"{name}.wav"
        sf.write(str(wav), case["y"], case["sr"])
        names = [hz_to_name(h) for h in case["true_hzs"]]
        write_chord_xml(OUT / "double_stops" / f"{name}.musicxml", case["true_hzs"])
        manifest.append({"category": "double_stops", "name": name, "pitches": names,
                         "true_hz": [round(h, 2) for h in case["true_hzs"]],
                         "sr": case["sr"], "duration_s": round(len(case["y"]) / case["sr"], 3)})

    # 2. one clean two-note example per interval class (D4 base)
    base = note_hz("D4")
    for name, semis in INTERVALS:
        hzs = [base, base * 2 ** (semis / 12.0)]
        y = synth_voices(hzs, seed=100 + semis)
        sf.write(str(OUT / "intervals" / f"{name}.wav"), y, SR)
        write_chord_xml(OUT / "intervals" / f"{name}.musicxml", hzs)
        manifest.append({"category": "intervals", "name": name, "pitches": [hz_to_name(h) for h in hzs],
                         "true_hz": [round(h, 2) for h in hzs], "sr": SR,
                         "duration_s": round(len(y) / SR, 3)})

    # 3. 3-4 note rolled string chords
    for name, notes, roll in CHORDS:
        hzs = [note_hz(n) for n in notes]
        y = synth_voices(hzs, roll=roll, seed=200)
        sf.write(str(OUT / "chords" / f"{name}.wav"), y, SR)
        write_chord_xml(OUT / "chords" / f"{name}.musicxml", hzs)
        manifest.append({"category": "chords", "name": name, "pitches": notes,
                         "true_hz": [round(h, 2) for h in hzs], "sr": SR,
                         "duration_s": round(len(y) / SR, 3), "rolled_s": roll})

    # 4. monophonic condition benches (audio + note sequence both known)
    for b in all_benches():
        sf.write(str(OUT / "mono" / f"{b.name}.wav"), b.y, b.sr)
        seq = [(n.hz, n.dur_s) for n in b.notes]
        try:
            write_seq_xml(OUT / "mono" / f"{b.name}.musicxml", seq)
        except Exception as e:  # noqa: BLE001 — some odd durations may not engrave
            print(f"  (skipped musicxml for {b.name}: {e})")
        manifest.append({"category": "mono", "name": b.name,
                         "pitches": [hz_to_name(h) for h, _ in seq if h > 0],
                         "sr": b.sr, "duration_s": round(len(b.y) / b.sr, 3),
                         "n_notes": len(seq)})

    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2))
    n_wav = sum(1 for _ in OUT.rglob("*.wav"))
    n_xml = sum(1 for _ in OUT.rglob("*.musicxml"))
    print(f"Wrote {n_wav} .wav + {n_xml} .musicxml + manifest.json to {OUT}")
    for sub in ("double_stops", "intervals", "chords", "mono"):
        print(f"  {sub:13} {sum(1 for _ in (OUT / sub).glob('*.wav'))} files")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
