# Bow-control test & tuning protocol

These takes turn a recording session into **ground-truth data** for the on-device bow-control
scorer (`apps/app/src/practice/BowCheck.tsx`). The scorer grades nothing but *how the bow is
drawn* on an open string. To make it better — and to decide which **strands** (cleanliness,
evenness, …) are worth grading and how — I need recordings that are **good**, and recordings
that are **bad in exactly one way at a time**. The single-fault takes are what prove a strand
fires for its *own* fault and ignores the others, and they're what set the score thresholds.

Analyze any take (or a whole folder) with the offline harness, which runs the *exact* on-device
pitch pipeline over the audio:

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
