# PARKED — "Play against a pro" (audio-to-audio comparison)

> **Status: parked, not on `main`.** The `app/compare/` module (chroma + DTW
> alignment, `POST /compare`, and its tests) was removed from `main`. It had **no
> client UI and no call sites in `apps/app/src`** — it was a working server endpoint
> nothing reached. This document preserves the design and, more importantly, the
> feasibility analysis, so the idea can be revived deliberately rather than
> re-derived. It **does not describe code that ships today.**

## What it did

Upload your take plus a reference/professional recording. The server extracted
L2-normalised CQT chroma from both (`librosa.feature.chroma_cqt`, hop 512 ≈ 23 ms),
aligned them with `librosa.sequence.dtw` under a cosine metric, and turned the warp
path into an overall similarity score, a 12-segment green/yellow/red breakdown, a
tempo ratio, where you ran ahead of / behind the reference, and recommendations.

No MusicXML needed — it worked straight from two recordings. That was the appeal,
and also the root of the problem.

## Why it was cut

**The wins that survive are a narrow slice, and the headline win doesn't survive at
all.** You are comparing a phone recording in a bedroom against a mastered
commercial record. Most of the measured difference is not playing:

| Dimension | Survives an uncontrolled recording chain? | Why |
|---|---|---|
| Relative timing / tempo arc | ✅ Robust | The DTW warp path is nearly immune to EQ, mic, room |
| Vibrato rate (Hz) | ✅ Robust | A property of the f0 contour, not of the microphone |
| Vibrato extent (¢) | ✅ Mostly | Needs clean f0 |
| Relative intonation | ⚠️ Only after tuning normalization | The reference may be at A=442/443, or baroque A=415 |
| Dynamic *shape* | ⚠️ Partly | Mastering compression flattens the real arc |
| Absolute loudness / dynamic range | ❌ | Meaningless after a limiter |
| **Tone / timbre quality** | ❌ **Fundamentally** | Strad + hall + close mic + EQ vs. an iPhone. You would be grading the microphone |

Tone is what players most want compared and is exactly the one that is
irrecoverably confounded. A "your tone vs. theirs" number would be dishonest.

Three further problems:

- **Commercial classical records are spliced comps of many takes.** The student would
  be chasing a performance no human ever gave in one continuous pass.
- **Polyphony breaks pitch analysis.** With piano or orchestra behind the soloist,
  monophonic f0 extraction of the solo line fails. (Chroma still *aligns* fine — which
  is why chroma was the right choice for alignment and the wrong basis for grading.)
- **Deviating from a pro is not an error.** Professionals deliberately stretch time
  and lean leading tones sharp. Grading "closeness to a reference" penalizes a student
  for playing *more* accurately than the recording, and teaches imitation over
  musicianship. Tentacle already models this tension in its expressive-intonation mode.

**Therefore: comparison against a reference is a _descriptive_ tool, not a grading
tool.** It should never produce a score out of 100. The shipped implementation did
exactly that, which is the core reason it was removed rather than wired to a UI.

## The licensing blocker

The unsolved practical problem, independent of the signal processing: **where do the
reference recordings come from?** Commercial recordings are copyrighted and cannot be
shipped. Pre-1923 recordings are public domain in the US but are noisy 78 rpm
transfers whose intonation norms students should not copy.

## If it is ever revived: use the score as the pivot

Do **not** align audio→audio. Align both performances to the **score**:

- **Offline, once:** reference recording → score alignment → a small JSON annotation.
  Per note: onset deviation (ms), duration, vibrato rate/extent, relative loudness.
- **At runtime:** the client already aligns the student to the score in real time.
  Compare **note k to note k**.

This is better on every axis:

- **Robust** — the score is ground truth; errors don't compound between two unknowns.
- **Semantic** — "at m14 beat 2 she stretches +38 ms and you rush 10 ms early",
  instead of "segment 7: yellow".
- **Cheap** — runtime is comparing two arrays of numbers; trivially on-device and
  offline. The expensive, fragile direct-DTW path was also the less accurate one.
- **No audio shipped** — only the derived annotation.

**And make the reference the teacher's, not a pro's.** Tentacle already has
Classrooms and a lesson recorder. A teacher records a passage once; it becomes an
annotated reference attached to an assignment. This removes the licensing problem
entirely and is pedagogically better — the student matches their own teacher's
interpretation, which is what actually happens in a studio.

## Known limitation to design around

Per-note timing comparison inherits the onset-detection wall already established for
the live path: sustained vibrato produces false onsets, and that was proven physical
rather than fixable by gating (four gate designs were tried and rejected). Any revived
feature should be scoped to detached/articulated passages, where per-note timing
deltas are reliable, and should not claim precision on long vibrato notes.

## Revival checklist

1. Decide it is a **descriptive** feature — no similarity score, no grade.
2. Source references from **teachers** (Classroom assignment flow), not commercial recordings.
3. Align reference → score offline; ship only the JSON annotation.
4. Compare per-note against the student's existing score alignment.
5. Restrict claims to timing arc, rubato shape, and vibrato usage. Never tone.
