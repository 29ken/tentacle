# Run the OMR accuracy campaign

A ready-to-paste prompt for a future Claude Code session to drive the **real**
OMR accuracy (Claude vision reading the page) as high as it goes toward 99%,
across the whole string family and every difficulty category.

It can't run today without an API key — the vision engine needs an
`ANTHROPIC_API_KEY`, and each rendered page is a billed API call. When you're
ready:

1. Create a key at <https://console.anthropic.com/settings/keys> and add a little
   credit under **Plans & Billing** (API usage is pay-as-you-go, separate from any
   Claude subscription).
2. Add it to your shell so the agent's shell can see it:
   `export ANTHROPIC_API_KEY=sk-ant-...` in `~/.zshrc`.
3. Open Claude Code in this repo, paste the prompt below, and say **go**.

Rough cost: the default engine is Opus 4.8. A full `--per-category 20` run is
~800 rendered pages (4 instruments × 10 categories × 20) and a few tens of
dollars; iterate on small subsets and only do full runs to confirm.

---

```
You're in the Tentacle app repo. There's an OMR (sheet-music-image → MusicXML)
accuracy harness at apps/server/app/omr/eval/. Drive the REAL OMR accuracy as
high as you can toward 99%, across the whole string family, iterating over all
music categories. Accuracy is the priority; cost is not a concern. Read this
whole prompt before starting.

WHAT'S ALREADY BUILT
- Closed-loop harness: generates labeled ground-truth scores → renders each to a
  PNG headless (music21 → verovio → resvg) → runs the OMR engine → scores the
  prediction against the original (note accuracy %, F1). Scoring is chord-aware,
  so double stops count.
- The corpus spans the STRING FAMILY, each in its real clef and register:
  violin (treble), viola (alto), cello and double bass (bass clef) — so the loop
  measures alto/bass-clef reading, not just the violin's treble staff.
- 10 categories: scale, arpeggio, fast, double_stops, accidentals, dotted,
  meters, keys, ledger, mixed.
- Real engine = "vision" (Claude reads the page image), in
  apps/server/app/omr/vision.py. It detects and reports the clef, then reads
  pitches relative to it. Needs ANTHROPIC_API_KEY.
- CLI: cd apps/server && python scripts/eval_omr.py --engine vision
       --per-category 20 --out _results/omr
  Flags: --per-category N, --categories cat1,cat2, --instruments violin,cello,
  --engine vision|oemer. The report breaks accuracy down BOTH per category and
  per instrument.
- Tests: apps/server/tests/test_omr_eval.py (run with pytest).

MODEL
- Run everything on claude-opus-4-8 (the engine's default — the strongest model).
  Do NOT switch to a cheaper model to save cost; I have the budget and want
  maximum accuracy.

SAMPLES (corpus size = instruments × categories × per_category)
- 4 instruments × 10 categories means --per-category 20 is already 800 rendered
  pages per full run. Use:
    * a full run at --per-category 20 for routine measurement,
    * --per-category 30 for a final high-confidence confirmation,
    * SUBSETS while iterating — scope to the weak cells, e.g.
      --instruments cello,bass --categories double_stops,fast --per-category 20.
- Don't judge any (instrument, category) cell off a handful of samples.

HONESTY RULES (do not break these)
- Any "86.8%" figure from earlier was a FAKE mock engine used only to demo the
  table format — ignore it. The real vision engine has never been measured.
- Do NOT tune the scorer (accuracy.py) to inflate numbers. Improve the actual
  transcription — the prompt + output schema in vision.py, and the repair pass
  in repair.py — never the measurement.
- Print REAL numbers per category AND per instrument every run. Stop when
  accuracy plateaus and tell me the honest ceiling; don't loop forever chasing
  exactly 99% if the hardest cells (bass-clef double stops, fast passages)
  genuinely cap out lower.

THE LOOP
1. Baseline: full run (--per-category 20), record accuracy per category AND per
   instrument.
2. Find the worst (instrument, category) cell. Inspect the actual failures
   (predicted vs ground-truth notes) to see WHY. A whole line shifted by a
   third/sixth/octave is the signature of a mis-read clef — the prime suspect
   for viola (alto) and cello/double bass (bass clef).
3. Make ONE targeted change to the vision prompt/schema or the repair pass.
4. Re-run just that cell (--instruments X --categories Y) for fast feedback. Keep
   the change if it helps, revert if not — and watch you don't regress the rest.
5. Repeat until it plateaus → full confirmation at --per-category 30 across all
   instruments and categories. Report both breakdown tables after every run.

Follow this repo's CLAUDE.md git rules (never push main; work in a worktree;
merge to local main only when I ask). ANTHROPIC_API_KEY will already be set in
my shell profile before you start. Begin with the baseline run.
```
