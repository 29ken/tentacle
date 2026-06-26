# Engine eval samples — REAL recordings

This folder is for your **real violin recordings** only. Synthetic/generated test audio
lives in [`../samples_synthetic/`](../samples_synthetic/) — keep the two strictly apart so a
"real vs synthetic" comparison is never muddled.

Drop **matching pairs** here — a score and a recording of *that same piece*, with
the **same base name**:

```
samples/minuet.musicxml      # the score (.musicxml / .xml / .mxl)
samples/minuet.wav           # your recording (.wav / .flac / .ogg / .m4a / .mp3 / .webm)
```

Add as many pairs as you like (twinkle, scale-a-major, …). Then, from `apps/server`:

```bash
python scripts/eval_engines.py                 # all installed engines
python scripts/eval_engines.py --a4 442        # if you tune to A=442
python scripts/eval_engines.py --engines yin,pyin,swiftf0
```

It prints, per engine: detector runtime, note coverage, median |cents|, and the
take's score — so you can compare YIN / pYIN / SwiftF0 on *your* audio.

Notes:
- Install SwiftF0 first to actually test it: `pip install swift-f0` (else its column
  falls back to pYIN, shown in the "ran" column).
- The recording should be just the piece (a little lead/tail silence is fine; the
  pipeline trims it). The score must match what you played.
- This folder is gitignored — your recordings stay local.
