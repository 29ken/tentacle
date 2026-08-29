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

## Synthetic takes — both engines on the same mistimed playing

`run.sh synth <manifest.json> [--calibrate ontime]` grades takes minted by the
server's `scripts/rhythm_matrix.py` — one piece rendered under known timing
perturbations (uniformly fast/slow, accel./rit., a held or dropped beat, jitter,
swing, late entries after rests, détaché, pp, noise, vibrato) — on their KNOWN
click grid, with no `fitGrid`, because the app never fits: it grades against
its own metronome. The driver runs the server's `/analyze` path on the same
audio and writes both verdicts next to the truth under both definitions
(`apps/server/tests/RHYTHM_MATRIX.md`). Run it from `apps/server`:

```bash
.venv/bin/python -m scripts.rhythm_matrix --out tests/RHYTHM_MATRIX.md [--verbose]
```

`--calibrate` measures each cue's delay on the on-click control take and grades
every take with those instead of `CUE_DELAY_MS` — synthetic notes change pitch in
one sample and attack in 20 ms, so the pitch cue sits ~70 ms from where a real
bow puts it, while `attack` (−70) and the count-in clicks (−39) come out
identical to the phone. Both sets are printed in the report.

## Timing calibration — where the constants come from

A detected onset is not the note's start: each cue reads a different signal and
sits its own distance from the truth. Uncalibrated, that alone made a take played
ON the click score 76 while the server's deep report said 99.8 for the same
playing. `onsets.CUE_DELAY_MS` removes it, and this harness is how the numbers
were measured and how they get re-measured:

```bash
./run.sh bundle bundles/*.json        # per-take medians; on-click takes → ~0
```

Calibrated 2026-08-19 on the eight app bundles (one violin, one mic-calibrated
phone). Median offset of the takes played on the click:

| cue        | reads                          | fires   | measured |
|------------|--------------------------------|---------|----------|
| `attack`   | window rms crossing RMS_SOUND  | early   | −70 ms   |
| `pitch`    | the smoothed contour moving    | late    | +45 ms   |
| `reattack` | the envelope's turning point   | ~on     | −25 ms   |

Two things are worth knowing before touching them:

- **The `attack` figure has an independent witness.** The count-in clicks are
  events whose true time the app knows exactly, and their leading edge lands at
  −71…−84 ms across all eight bundles — the same number Ken's staccato playing
  gave. That agreement, from two unrelated sources, is what makes −70 a
  measurement rather than a fit.
- **`reattack` must fire at the DIP, not the recovery.** A bowed re-attack dips
  to ~40% and climbs back slowly, so waiting for `riseRatio` put the onset ~490 ms
  late on `repeated` — three quarters of a beat, read as a player dragging badly.

Anything measured per take rather than per pipeline is handled separately: the
count-in clicks give each take its own clock reading (`measureClickOffsetMs`),
applied as a deviation from `REFERENCE_CLICK_OFFSET_MS` so a route that was never
latency-calibrated stops costing the player rhythm points. Through headphones,
or with echo cancellation on, the mic never hears the click and the correction is
simply 0.

Expect these after a change (whole app chain, `bundle`):

| take        | rhythm | why                                    |
|-------------|--------|----------------------------------------|
| `ontime`    | ~95    | one genuinely late note in fifteen     |
| `staccato`  | 100    | on the click                           |
| `staccato2` | 100    | on the click                           |
| `repeated`  | ~71    | played with some notes late            |
| `rests`     | ~79    | one early entry and one late, by design|
| `late`      | ~14    | deliberately behind                    |
| `rush`      | ~11    | deliberately ahead                     |
| `soft`      | withheld | pp: the detector followed 1 of 15    |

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
