# OMR accuracy loop

A closed loop for measuring and improving sheet-music → MusicXML accuracy:

```
ground-truth MusicXML ──render──▶ PNG ──OMR engine──▶ predicted MusicXML
                   └────────────── compare (per category) ──────────────┘
```

Because the score is *generated from* MusicXML, the correct answer is known
exactly, so note-level accuracy is measurable — and broken down by the cases that
actually break OMR (fast runs, double stops, accidentals, key/meter variety,
ledger lines), so a regression can't hide behind strong scale numbers.

The corpus spans the whole string family — **violin** (treble clef), **viola**
(alto clef), **cello** and **double bass** (bass clef) — so the loop measures
clef and register reading, not just the violin's treble staff. The report breaks
accuracy down per instrument as well as per category, so a clef the engine can't
read (often bass) can't hide behind a strong violin mean.

## Run it

From `apps/server` (rendering deps `verovio` + `resvg-py` are in `requirements.txt`):

```bash
# Claude vision (reads the page) — the high-accuracy path. Needs ANTHROPIC_API_KEY.
python scripts/eval_omr.py --engine vision --per-category 5 --out _results/omr

# Local oemer engine — no key (slower, lower ceiling).
python scripts/eval_omr.py --engine oemer --per-category 3

# Just the hard categories, with scan-like degradation.
python scripts/eval_omr.py --engine ensemble --categories double_stops,fast,accidentals --degrade scan

# Only the bass-clef instruments (e.g. to debug cello/bass reading).
python scripts/eval_omr.py --engine vision --instruments cello,bass
```

`--instruments` selects from `violin,viola,cello,bass` (default: all four). The
corpus is `instruments × categories × per_category` samples, so scope a run with
`--instruments` / `--categories` to keep the count (and API cost) down.

Output is a per-category table plus, with `--out`, a `report.json` and the
rendered images + predicted MusicXML for inspection. `note_accuracy` is the
fraction of printed pitches transcribed at the right time *and* pitch (a double
stop counts as two — getting only the top note is not a free pass).

## Iterate ("over and over")

1. Run the benchmark, save `report.json`.
2. Change the engine (prompt, schema, validators, preprocess…).
3. Run again; `benchmark.compare_reports(before, after)` prints the per-category delta.

The vision path is where ~99% lives — `oemer` is a useful no-key baseline but a
deep-learning CNN with a much lower ceiling, and it is fragile on sparse synthetic
staves. Drive the loop with `--engine vision` (or `ensemble`) once a key is set.

## Real scans (IMSLP etc.)

Drop paired files in a folder and point `--corpus-dir` at it:

```
real/bach_partita.pdf        # or .png/.jpg/.heic — the scan
real/bach_partita.musicxml   # a reference transcription (the ground truth)
```

Images **with** a matching `.musicxml` are scored; images **without** one are
still transcribed (so you can eyeball the output) but produce no number.

```bash
python scripts/eval_omr.py --engine vision --corpus-dir testdata/omr/real --out _results/real
```

## Files

| file | what |
|------|------|
| `corpus.py` | generate labeled ground-truth MusicXML (seeded, reproducible) |
| `render.py` | MusicXML → PNG headless (verovio + resvg), optional scan degrade |
| `benchmark.py` | render → OMR → compare → per-category report; CLI via `python -m app.omr.eval.benchmark` |
