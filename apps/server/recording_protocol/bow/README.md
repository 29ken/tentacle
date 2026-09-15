# Bow-control test & tuning protocol

These takes turn a recording session into **ground-truth data** for the on-device bow-control
scorer (`apps/app/src/practice/BowCheck.tsx`). The scorer grades nothing but *how the bow is
drawn* on an open string. To make it better — and to decide which **strands** (cleanliness,
evenness, …) are worth grading and how — I need recordings that are **good**, and recordings
that are **bad in exactly one way at a time**. The single-fault takes are what prove a strand
fires for its *own* fault and ignores the others, and they're what set the score thresholds.

Analyze any take (or a whole folder) with the offline harness, which runs the *exact* on-device
pitch pipeline over the audio. Both harnesses need **ffmpeg** on `PATH` and **Node >= 22.18** —
they import the app's TypeScript (`src/pitch/yin.ts`, `src/practice/bowScore.ts`) directly, which
only works once Node strips types by default; Node 20 (what CI pins) fails with
`ERR_UNKNOWN_FILE_EXTENSION` before either harness runs.

```bash
cd apps/app
node scripts/bowcheck-analyze.mjs path/to/take.m4a            # one take
node scripts/bowcheck-analyze.mjs --dir ../server/recording_protocol/bow   # table over a folder
node scripts/bowcheck-analyze.mjs take.m4a --csv frames.csv   # dump per-frame clarity/rms/hz
```

## How to record

- **iPhone Voice Memos is perfect** (`.m4a`). Quiet room, phone roughly where you'd actually
  prop it to use the feature (~30–50 cm). **No EQ, no processing.**
- **Tune your open strings first** (A=440 or note your A).
- **One take = one string = one fault.** Keep the take to a **single open string** and a
  **single deliberate fault** (for the "bad" ones). Exaggerate the fault clearly — clean
  separation makes the thresholds easy to place; your honest `warmup`/`clean` takes then
  bracket the realistic range.
- **~25–30 s each.** Long enough for several whole bows.
- **Metronome OFF** for everything except the one AEC take below — a click bleeding into the
  mic confounds calibration. Pace yourself ~1 whole bow per 3–4 s.
- **Two of the strands need *continuous legato* bowing** (no gaps between strokes — just reverse
  direction at frog and tip). Those takes are marked **LEGATO** below. Without that, the harness
  can't tell a bow *change* from a *rest*.

Drop the files in this folder (`apps/server/recording_protocol/bow/`) with these **exact names**
(audio here is gitignored — stays local):

## The takes (~12, about 10–12 min)

### Baseline — "what good looks like" (calibrates per-string clarity floors)
| file | how to play |
|---|---|
| `clean_A.m4a` | **LEGATO.** Slow, even, clean continuous whole bows on **open A**. Your best tone. The 90+ reference. |
| `clean_D.m4a` | Same on **open D**. |
| `clean_G.m4a` | Same on **open G** (darkest string — clarity reads lower; this is why per-string baselines matter). |
| `clean_E.m4a` | Same on **open E** (brightest — and the string most prone to whistle). |

### Strand 1 — Cleanliness (tone purity)
| file | how to play |
|---|---|
| `scratch_A.m4a` | Deliberately **over-pressed / crunchy / scratchy** the whole time, on open A. Bow speed otherwise steady. |
| `surfacenoise_A.m4a` | The **opposite** fault: too little weight / bow too fast near the fingerboard → glassy, airy, whistling, surface-y. |
| `onescratch_A.m4a` | Mostly clean, but with **2–3 brief deliberate scratches** mid-stroke. (Tests whether a short scratch is caught — today's mean-clarity grade barely notices it.) |

### Strand 2 — Dynamic evenness (steady volume across the bow — the real "even bow")
| file | how to play |
|---|---|
| `bulge_A.m4a` | **LEGATO.** Clean tone, but **swell-and-fade every bow**: loud in the middle, soft at both ends. The classic uneven bow. |
| `fade_A.m4a` | **LEGATO.** Clean, but **strong at the frog and dying toward the tip** (running out of weight/bow). |

### Strand 3 — Bow-change smoothness
| file | how to play |
|---|---|
| `roughchanges_A.m4a` | **LEGATO (try to).** Clean and even *within* each stroke, but **jerky / bumpy / gappy direction changes** — stop-start or accent at frog and tip. The gaps are the fault. |
| `smoothchanges_A.m4a` | **LEGATO.** Deliberately **seamless, "hidden" bow changes**, otherwise the same. The good counterpart. |

### Strand 4 — Pitch steadiness (does bow pressure bend the open string?)
| file | how to play |
|---|---|
| `growl_A.m4a` | **LEGATO.** **Over-press** so the open A **growls / wavers in pitch**. Tests whether pitch wobble on an open string is a usable bow-control signal or just detector noise. |

### Realism / sanity
| file | how to play |
|---|---|
| `warmup_A.m4a` | **LEGATO.** A **normal, honest warm-up** the way you'd really play. Should land "good but not perfect." |
| `beginner_A.m4a` | *(optional)* Imitate an early player — a bit of everything wrong. Should score low across the board. |

### Optional — AEC / metronome path
| file | how to play |
|---|---|
| `clean_metro_A.m4a` | *(optional)* Same as `clean_A`, but recorded **with a metronome clicking out loud** (or recorded through the app with AEC on). Tests the echo-cancel warm-up and click-bleed handling — a different question from the scoring above. |

## What I do with them

For each take the harness prints the **current** score (so we see where today's engine is wrong)
and the **candidate** strands (`meanClarity`, `p10Clarity`, `breakFrac`, per-stroke `dynCV`,
bow-change `depth`/`clarity`, pitch `cents sd`). With good-vs-single-fault pairs I can:

1. confirm each strand **moves for its own fault** and stays flat for the others (orthogonality),
2. set the **thresholds** from where good and bad separate (instead of the current single-recording
   guesses), and
3. drop any strand that **doesn't actually discriminate** on real audio.

Then the validated strands + thresholds get ported into `BowCheck.tsx`.

## Two harnesses: whole-take vs live

`bowcheck-analyze.mjs` feeds a take to the strands **all at once**. That is the right tool for
setting thresholds, but it is **not the number a player sees**. On device the score comes from a
**3.41 s rolling window** recomputed every 200 ms, and the take score sent to the student model is
the **median of those ticks**. Two different numbers, and they disagree.

`bowcheck-replay.mjs` closes that gap: it streams the take through the live loop frame by frame —
same rolling window, same tick cadence, same aggregation gates as `BowCheck.tsx` — and it does so
by **importing the real `bowScore.ts`**, so it runs the shipping engine rather than a mirror.

```bash
cd apps/app
node scripts/bowcheck-replay.mjs --dir ../server/recording_protocol/bow   # table over the set
node scripts/bowcheck-replay.mjs take.m4a --csv ticks.csv                 # per-tick trajectory
node scripts/bowcheck-replay.mjs take.m4a --gain -12                      # replay 12 dB quieter
node scripts/bowcheck-replay.mjs take.m4a --sweep                         # level cliff (see 3)
```

### What it measured (2026-08-18, the 18 takes in this folder)

**1. The score is not slow to appear — it is slow to become *real*.** A number shows **0.2–0.4 s**
after the bow starts sounding, and a tick starts counting toward the take at **~1.8 s**. But a
strand that is still warming up scores a **free, neutral 100**, and the evenness strand — the one
that grades the single most common fault, an uneven bow — does not start grading until:

| take | evenness starts grading |
|---|---|
| `clean_A` / `warmup_A` | **20.9 s / 20.1 s** |
| `clean_D` / `clean_E` / `clean_G` | 18.4 / 19.4 / 18.6 s |
| `bulge_A` (the uneven-bow fault itself) | **18.2 s** |
| fastest take in the set (`bounce_B`) | 9.5 s |

It needs `DYN_WARMUP_STROKES` (3) completed strokes of ≥`DYN_MIN_DUR_S` (1.5 s), and strokes are
segmented at envelope **dips** below `DYN_DIP_RATIO` (0.6) of the flanking peaks. A *good* legato
bow change barely dips — so **the smoother the bowing, the longer the strand stays asleep.** For
the first ~20 s of a clean take, the player is being graded by three strands out of four.

**2. That warm-up is also the sensitivity bug.** Because the submitted score is the *median* over
all kept ticks, the inflated warm-up ticks dominate. Re-taking the same median over **only** the
ticks where every strand was actually grading (`warm` column) gives:

| take | live (submitted today) | warm-ticks only | batch whole-take |
|---|---|---|---|
| `bulge_A` — classic uneven bow | **94** | **68** | 69 |
| `scratch_A` | 19 | 3 | 18 |
| `onescratch_A` | 70 | 57 | 61 |
| `fade_A` | 78 | 70 | 73 |
| `clean_A` | 100 | 98 | 95 |
| `clean_D` / `clean_G` | 98 / 94 | 98 / 95 | 92 / 91 |
| `warmup_A` (honest) | 99 | 99 | 95 |
| `smoothchanges_A` | 97 | 98 | 96 |

Dropping the warm-up ticks costs the **good** anchors ~0–2 points and costs `bulge_A` **26**. A
deliberate, exaggerated swell-and-fade currently submits **94/100** — indistinguishable from clean
bowing. That is the "it isn't sensitive" complaint, measured.

**3. Mic level does not delay the *first* number — but below a hard cliff it kills the take.**
`--gain -18` replays `clean_A` 18 dB down and the first number still appears at **0.3 s**, so level
is not what makes the score slow. But `--sweep` walks the whole curve, and the cliff is only about
**3 dB wide**:

| gain | median bowed rms | headroom | frames under gate | a number on screen | kept ticks | filed |
|---|---|---|---|---|---|---|
| 0 dB | 0.0908 | 19.2 dB | 0 % | 99 % | 109 | 100 |
| −12 dB | 0.0228 | 7.2 dB | 0 % | 99 % | 109 | 100 |
| −18 dB | 0.0119 | 1.5 dB | 18 % | 99 % | 106 | 100 |
| **−21 dB** | 0.0106 | 0.5 dB | **86 %** | **56 %** | **0** | **NOTHING** |
| −24 dB | — | — | — | — | 0 | never detects a bow |

Same bowing, only the level changes. At −21 dB the window almost never holds the 12 sounding
frames `score()` needs, so the number **flickers on for barely half the ticks**; it never holds the
80 frames a counted tick needs, so **nothing is ever filed**; and the detected bow onset slips 1.6 s
late. That is exactly "loud playing works, normal playing doesn't."

Two things make this worse than it looks. `BOW_RMS_MIN` is an **absolute** threshold, so it encodes
an assumption about capture level that nothing enforces. And **these takes were recorded in Voice
Memos, which applies its own processing/AGC, while the app opens the mic with
`autoGainControl:false`** — so 0 dB in this table is optimistic about what BowCheck actually hears.
Side effect worth noting: a quiet take also scores **higher** (98 vs 95), because frames under the
gate are dropped from grading rather than counted against the player.

`BowCheck` now prints a live `mic … · level … dB over gate · …% of window sounding` line while
running, which is how to find out which side of that cliff a given phone and player sit on.

**4. Continuity's warm-up gate counts silence.** It waits for `REV_MIN_FRAMES` (120) *samples*, and
silent frames are pushed to the buffer too — so on a take where the player waits ~2.5 s before
bowing, the gate is already satisfied and the strand "starts grading" a window that is entirely
silence (the harness reports this as a negative time). It measures nothing until real bowing fills
the window, so no score is harmed; the gate just is not gating what it intends to.

### What this does *not* measure

Time from tapping **Start** to the first frame arriving — `getUserMedia`, the `AudioContext`, and
`audioWorklet.addModule` all sit in front of it. A Voice Memos recording begins after its own mic
is already open, so **no recording can measure it**; that half needs a timing probe on the phone.
