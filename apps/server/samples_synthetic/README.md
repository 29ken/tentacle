# Synthetic eval corpus (machine-generated)

Frozen, labelled copies of the synthetic test recordings the benches generate, each with
a companion **MusicXML score** of the same base name — the same `.wav` / `.musicxml`
pairing as the real recordings, so any score-informed tool can consume them.

> **This folder is SYNTHETIC and fully reproducible.** Your **real violin recordings**
> live in [`../samples/`](../samples/) — keep the two strictly separate.

Regenerate everything (deterministic):

```bash
cd apps/server
python scripts/export_synthetic_corpus.py
```

## Layout

| folder | what | count |
|---|---|---|
| `double_stops/` | the 8 canonical double-stop / rolled-chord cases (`tests/synth.py`) | 8 |
| `intervals/` | one clean two-note example per interval class, unison…octave (D4 base) | 13 |
| `chords/` | 3–4 note rolled string chords (G/D major, open-4, C-major-4) | 4 |
| `mono/` | the 15 monophonic condition benches (scales, vibrato, noise, dynamics, …) | 15 |

`manifest.json` indexes every file: category, pitches, true Hz, sample rate, duration.

## Notes

- The **audio is the ground truth** for timing/pitch. The MusicXML carries the **pitches**
  (the score-informed prior); rhythm is approximate — rendered at 60 bpm and quantised to
  16ths, since several benches use durations that don't engrave cleanly.
- Source: additive violin-ish harmonics (bridge-hill formant, vibrato/noise/weak-fundamental
  as the bench dictates). It reproduces coincidence-masking and beating but **not** real-violin
  inharmonicity, body resonance, or sympathetic strings — so results here are a *ceiling*;
  validate the real numbers against `../samples/`.
- `*.wav` is gitignored (regenerable via the script); the `.musicxml` + `manifest.json` are the
  labels and are kept.
