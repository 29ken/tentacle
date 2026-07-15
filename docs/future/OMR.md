# PARKED — Optical Music Recognition (sheet photo/PDF → MusicXML)

> **Status: parked, not on `main`.** The entire OMR subsystem (server pipeline,
> engines, reconcile, repair, vision, preprocess, validators, remote, eval, the
> `/jobs` API, and the client scan wizard) was **removed from `main` in commit
> `87f7a3a` "library: remove OMR"** (−5309 lines). This document preserves the
> design so it can be revived deliberately, not reconstructed from memory. It is a
> **record of a former subsystem and a future option — it does not describe code
> that ships today.**

## Why it was cut

OMR was the single most expensive subsystem to build and maintain, and it sat off
the product's critical path (a string player's core loop is *play → get graded*, not
*scan a photo*). The 2026-07-14 audit rated it a D and judged the removal correct:

- **Over-built for a two-person team.** A four-engine ensemble (commercial remote
  API + Claude vision + `oemer` + Audiveris) plus a rule-vote reconciler plus a
  targeted LLM repair pass is a lot of surface area to keep working.
- **Uncapped cost.** The vision engine defaulted to a large model with **no per-job
  spend cap**, and the `/jobs` endpoint had **no auth, rate limit, or spend cap** —
  only a 20 MB body guard. A single-instance, in-memory job store meant a deploy
  mid-conversion dropped the job.
- **Accuracy ceiling on real input.** Accuracy was only ever measured on a synthetic
  corpus rendered from MusicXML (clean images), never on real phone photos, so any
  "high-90s" number was unrepresentative of a crumpled page shot at an angle. The
  rule-vote also can't arbitrate in-range wrong-pitch errors an LLM invents.
- **Legal exposure.** Audiveris is **AGPL** (see licensing note below), and the
  commercial + vision engines send user images to third-party APIs.

## The real gap the removal leaves — and the cheap replacement

Users still need a way to bring **their own** music in. Cutting OMR left **no
music-supply path beyond the bundled library and external providers**. The
recommended, cheap replacement is **user-uploaded MusicXML / `.mxl` import** — the
reader already exists in the pipeline, so it is days of work, not a rebuilt scanner.
Photo-scanning is a *nice-to-have* on top of that, not a prerequisite. If scanning
returns, first consider licensing a third-party OMR (PlayScore / Soundslice-style)
before re-owning a four-engine ensemble.

## What would need to be true to revive it

1. Import-by-MusicXML has shipped and demand for **photo** scanning is proven, not
   assumed.
2. There is a hard **per-job spend cap + per-user rate limit + auth** on any endpoint
   that calls a paid vision model.
3. The job store is **durable and multi-instance-safe** (a DB-backed job table, not
   an in-process dict — see `apps/server/app/lessons/jobs.py` for the pattern the
   codebase now uses).
4. Accuracy is measured on a **real-photo** corpus with an honest error bar, not only
   synthetic renders.
5. Audiveris ships **only after an explicit legal review** (AGPL §13, below).

---

## Preserved design (as it was before removal)

### Job-queue design (OMR-specific, now gone)

OMR was asynchronous: the client uploaded an image/PDF, got a job id, and polled for
the result. The queue was an in-process `asyncio.Queue` and the job store an
in-memory `dict` (`apps/server/app/jobs.py`), with `num_workers=2` and results
written to a local `_results/` directory — **jobs were lost on restart or redeploy,
and it did not scale beyond one instance.** The intended production successor was a
durable queue + workers + object storage, or a SQLite/DB-backed job store. (Note: the
surviving async workload — lesson processing — later adopted exactly that durable,
DB-backed pattern; see `docs/ARCHITECTURE.md → Async work & job records`.)

### OMR: Phase 1 accuracy pipeline

`apps/server/app/omr` turned a sheet-music image/PDF into MusicXML through staged,
independently-fallible layers (`omr/__init__.py` documented the stage list):

1. **Preprocess** — rasterize (PDF/HEIC), deskew via Hough staff-line detection,
   denoise, CLAHE contrast; failed safe to the uncleaned image.
2. **Engines** — one or more transcription engines produced candidate MusicXML. The
   default was an **ensemble**: a commercial remote API (if configured), a Claude
   *vision* engine, `oemer`, and Audiveris.
3. **Reconcile** — *no single OMR engine is trusted alone.* A per-measure, rule-based
   vote kept the candidate with the fewest music-rule violations (`omr/reconcile.py`,
   `omr/validators.py`). Ties stayed with the primary engine.
4. **Repair** — a targeted Claude pass that **only ever saw the handful of measures
   the validators flagged** (`omr/repair.py`), whose rewrite was applied *only if* it
   strictly lowered that measure's violation weight — so repair could never make a
   measure worse than the pre-repair transcription.
5. **Audio cross-check** — an optional later layer (`omr/pipeline.py`) after repair.

**Monophonic flattening:** the downstream consumer (single-line play-along scoring)
expects one note per beat, so `omr/musicxml.py` deliberately **flattened
voices/chords to the top line** — a scoping choice, not a bug.

Known limits at removal time: the vision engine defaulted to a large model with no
per-job spend cap; the rule-vote couldn't arbitrate in-range wrong-pitch errors an
LLM makes; and multi-page PDFs were stacked into one tall image before the vision
call.

### OMR: process-isolated engine design & licensing

Audiveris is **AGPL-licensed**, so it was run at **arm's length**: an unmodified
Audiveris binary invoked as a **separate process**, discovered via env/PATH,
exchanging files only — never bundled, linked, or patched into our code
(`omr/engines.py`). This "process-isolated engine" boundary is the standard "mere
aggregation" posture so the copyleft does not reach our source.

Obligations that persist **if the Audiveris engine is ever revived**: keep it
unmodified, keep pointing users at upstream source, do not distribute a patched
build, and re-review if it is ever run *modified over a network* (AGPL §13). **Ship
the Audiveris engine only after an explicit legal review.** The commercial remote OMR
engine and the Claude vision engine send user-uploaded images to a third-party API —
users must be told their uploads leave the device.
