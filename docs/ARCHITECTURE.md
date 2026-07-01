# Tentacle — Architecture notes

The single source of truth for the cross-cutting design decisions that source
comments refer to. Code comments cite the sections below by name (e.g.
`docs/ARCHITECTURE.md → Job-queue design`). This file replaces the older
`ROADMAP.md` references, which pointed at a document that was never committed.

This describes the system **as it is today**, and flags where a section is a
deliberate "good enough for now" shortcut with a known production successor.

---

## On-device vs server split

The product is a React/TypeScript client (shipped to web and, via Capacitor, to
iOS/Android) talking to a FastAPI backend. The dividing line is **latency-critical
and privacy-sensitive work runs on-device; heavy or content-serving work runs on
the server.**

Runs **on-device** (never touches the backend):

- the **tuner** and raw **pitch detection** (`pitch/` — pitchy MPM + a pitchfinder
  YIN octave veto),
- the **metronome** and **practice drills**,
- the **real-time intonation/rhythm grading** during play-along (`live/`,
  `scoring/`) — the green/yellow/red the player sees moment-to-moment.

Runs **on the server** (`apps/server`, reached only through `apps/app/src/api/client.ts`):

- **OMR** (sheet-image/PDF → MusicXML),
- **`/analyze`** — the deep, post-take performance report (librosa pitch/onset
  analysis, vibrato/tone metrics, coaching),
- **audio-to-audio comparison** (`/compare`),
- the searchable **library**, and
- the **note-timeline** for a piece (`/scores/{id}/notes`, `/library/.../notes`),
  which is parsed from MusicXML by music21 server-side.

The note timeline is the one subtlety worth calling out: play-along needs it to
grade against, and it is fetched from the server. To keep the play loop usable
offline, a fetched timeline is **cached durably** (`state/scoreCache.ts`, backed by
the Cache Storage API), so a piece practised once replays and grades **offline**
thereafter. The live grading math itself is always on-device — only the *first*
timeline fetch and the *optional* deep report are server round-trips.

Implication (own it, don't hide it): because the timeline, library, OMR, `/analyze`
and `/compare` are server-served, a hosted deployment is running a real service for
the **core loop**, not just for optional heavy features — with the attendant
uptime/latency/cost commitment. Pre-parsing bundled starter pieces to timeline JSON
at build time (so they are offline from first launch) is the way to shrink that
dependency for the built-in repertoire.

## Commercial / Backend Architecture

The backend is intentionally a thin, stateless-per-request FastAPI app in front of
CPU-bound analysis (librosa) and the OMR pipeline. Concurrency for the blocking
analyses is bounded by a semaphore sized to `cpu_count//2` to avoid BLAS
oversubscription; `/analyze` and `/compare` are defined as sync endpoints so
FastAPI runs them in its threadpool rather than blocking the event loop.

Uploads are guarded before they reach any parser: size caps (env-tunable), XXE /
billion-laughs rejection (`<!ENTITY`), `.mxl` zip-bomb decompression bounds, and
path-traversal checks on score ids. CORS defaults to `*` for local dev and **must**
be set to an explicit allow-list for any hosted deployment.

## Job-queue design

OMR is asynchronous: the client uploads an image/PDF, gets a job id, and polls for
the result. **Today the queue is an in-process `asyncio.Queue` and the job store is
an in-memory `dict`** (`apps/server/app/jobs.py`), with `num_workers=2` and results
written to a local `_results/` directory.

This is deliberately simple and is correct for a single-process dev/box deployment,
but it has a known limitation: **queued and completed jobs are lost on restart or
redeploy**, and it does not scale beyond one instance. The production successor is a
durable queue + workers + object storage (e.g. a hosted queue, worker pool, and S3),
or — cheaper at current scale — a SQLite-backed job store plus durable result
storage. Until then, treat OMR as **single-instance and ephemeral**: a deploy mid-
conversion drops the job, and the client should surface a retry rather than hang.

## OMR: Phase 1 Accuracy Pipeline

`apps/server/app/omr` turns a sheet-music image/PDF into MusicXML through staged,
independently-fallible layers (`omr/__init__.py` documents the stage list):

1. **Preprocess** — rasterize (PDF/HEIC), deskew via Hough staff-line detection,
   denoise, CLAHE contrast; fails safe to the uncleaned image.
2. **Engines** — one or more transcription engines produce candidate MusicXML.
   The default is an **ensemble**: a commercial remote API (if configured), a
   Claude *vision* engine, `oemer`, and Audiveris.
3. **Reconcile** — *No single OMR engine is trusted alone.* A per-measure,
   rule-based vote keeps the candidate with the fewest music-rule violations
   (`omr/reconcile.py`, `omr/validators.py`). Ties stay with the primary engine.
4. **Repair** — a targeted Claude pass that **only ever sees the handful of
   measures the validators flagged** (`omr/repair.py`), and whose rewrite is
   applied *only if* it strictly lowers that measure's violation weight — so repair
   can never make a measure worse than the pre-repair transcription.
5. **Audio cross-check** — an optional later layer (`omr/pipeline.py`) that slots
   in after repair.

**Monophonic flattening:** the downstream consumer (karaoke scoring of a single
line) expects one note per beat, so `omr/musicxml.py` deliberately **flattens
voices/chords to the top line**. This is a scoping choice, not a bug — polyphonic
transcription is out of scope for the single-line play-along path.

> Note on cost & known limits (see the audit): the vision engine defaults to a
> large model with no per-job spend cap, the rule-vote can't arbitrate in-range
> wrong-pitch errors an LLM makes, and multi-page PDFs are currently stacked into
> one tall image before the vision call. These are tracked as backend follow-ups.

## OMR: process-isolated engine design & licensing

Audiveris is **AGPL-licensed**, so it is run at **arm's length**: an unmodified
Audiveris binary is invoked as a **separate process**, discovered via env/PATH,
exchanging files only — never bundled, linked, or patched into our code
(`omr/engines.py`). This "process-isolated engine" boundary is the standard "mere
aggregation" posture so the copyleft does not reach our source.

Obligations that persist and must be honoured before shipping the Audiveris engine:
keep it unmodified, keep pointing users at upstream source, do not distribute a
patched build, and re-review if it is ever run *modified over a network* (AGPL §13).
**Ship the Audiveris engine only after an explicit legal review.** The commercial
remote OMR engine and the Claude vision engine send user-uploaded images to a
third-party API — users should be told their uploads leave the device.
