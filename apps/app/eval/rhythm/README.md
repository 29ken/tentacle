# Rhythm-detection eval — test & tune onset timing on real playing

The live rhythm grade rests on `src/live/onsets.ts`: detect note starts from the
raw pitch-frame stream, match them to the score grid, report per-note timing.
Its thresholds (rms floors, dip/rise ratios, pitch-jump size) are physical
claims about violin playing through a phone mic — this harness tests them
against **real audio with known timing ground truth**, two ways:

1. **No player needed — controlled variants of an existing recording.** Cut a
   real take at its detected onsets and move segments by *known* offsets
   (`shift`): real timbre, exact ground truth. The unshifted take exercises the
   legato/pitch cues; variants stress attacks, matching, and drift.
2. **The player as a one-time corpus — app bundles.** After any *Play live*
   take, the done screen's **"rhythm data"** link exports a JSON bundle holding
   the take-long raw frame log — the detector's exact input. Replay it here
   under any constants (`bundle --set …`) forever, without re-recording.

Everything runs the REAL production pipeline (pitchy MPM + YIN veto, 4096/1024
window/hop, window-wide rms — see `pipeline.ts`) — no mocks.

## Running

```bash
cd apps/app/eval/rhythm            # needs ffmpeg on PATH (brew install ffmpeg)

# What does the detector see in a real take? (+ full app chain with a score)
./run.sh baseline ../../../server/samples/minuet.wav \
         --score ../../../server/samples/minuet.musicxml [--verbose]

# Known-offset experiments: late half (+150ms), isolated ±120ms, 2% rushing
./run.sh shift <audio> --exp late150|alt120|rush --score <musicxml>

# Grid-search detector constants (original + late150 variant)
./run.sh sweep <audio> --score <musicxml>

# Replay app-exported bundles, optionally overriding constants
./run.sh bundle bundles/*.json --set dipRatio=0.6 --set riseRatio=1.8 [--verbose]
```

Any `--set key=val` (keys of `DEFAULT_ONSET_CONFIG`) also works on
`baseline`/`shift`, so a candidate config can be A/B'd end-to-end before
changing the defaults in `onsets.ts`.

## Reading the numbers

- **onset recall / median err** (`shift`): did the moved attacks get found, and
  how precisely? (2026-07-03 on minuet.wav: 98.8% recall, sub-ms median.)
- **app chain: N/M notes timed** — how many notes end with a `timingMs`. The
  old carryover-only path measured a small fraction; onsets should keep this
  near M (missing ≈ genuinely unplayed/undetectable notes).
- **rhythm summary** — what the player would be told. For `late150` expect
  ~half the notes `late` at ~150 ms; for `rush` expect all-`early` with
  `trendMsPerBeat ≈ −10` (2% of a 500 ms beat).
- **sweep** — `origRecall` counts score-grid notes found in the untouched take
  (±90 ms); `faPerMin` counts extra onsets. Mind overfitting: "false alarms"
  on one recording may be real ornaments — validate candidate constants on
  bundles of *different* pieces/articulations before adopting.

## Recording protocol (the "use myself as the sample" half)

One session gives a permanent corpus. On the phone, pick a piece with a mix of
stepwise notes, repeated notes, and rests (or do one scale + one piece), then
play these takes **against the click**, exporting each via *done screen →
"rhythm data"* (AirDrop the JSONs into `eval/rhythm/bundles/`, name them after
the intent, e.g. `ontime`, `late`, `rush`):

| take        | how to play                                              | what it validates                       |
|-------------|----------------------------------------------------------|-----------------------------------------|
| `ontime`    | nail the click, normal legato                            | false-positive rate, timing noise floor |
| `late`      | consistently just behind the click (~an 8th late)        | absolute lateness reads ~right size     |
| `rush`      | ignore the click, play noticeably faster                 | drift tracking + "rushing" trend        |
| `repeated`  | a repeated-note passage (same pitch), some notes late    | re-attack (rms dip) cue — pitch-blind   |
| `staccato`  | detached/short bows, on the click                        | attack cue; gaps must not read off-beat |
| `rests`     | piece with rests; come in early once, late once          | entries after silence, both directions  |
| `soft`      | play the whole take pp                                   | rms floors don't go deaf at low level   |

Then: `./run.sh bundle bundles/*.json` and check each take's rhythm summary
matches its intent (the `ontime`/`staccato`/`soft` takes should be quiet; the
others should read late/early/rushing as played). Tune with `--set`, adopt
winners into `DEFAULT_ONSET_CONFIG`, re-run everything (+ `npx vitest run
src/live/`) before shipping.

## Files

- `pipeline.ts` — audio → RawFrame via the real detector (mirrors worklet/usePitch)
- `musicxml.ts` — minimal score parser → PlayTimeline (eval-grade, not general)
- `align.ts` — fit bpm/offset of a free recording to its score grid
- `variants.ts` — known-shift audio surgery (fades, overlap-add)
- `run.ts` / `run.sh` / `build.mjs` — CLI (esbuild-bundled, plain node)
- `bundles/`, `.build/`, `out/` — local only (gitignored)
