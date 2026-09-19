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

- the **tuner** and raw **pitch detection** (`pitch/` — pitchy MPM + an owned YIN
  octave veto in `pitch/yin.ts`; the GPL YIN package it replaced is out of the
  lockfile, and `apps/server/tests/test_licenses.py` holds every shipped package to
  a licence allow-list),
- the **metronome** and **practice drills**,
- the **real-time intonation/rhythm grading** during play-along (`live/`,
  `scoring/`) — the green/yellow/red the player sees moment-to-moment.

Runs **on the server** (`apps/server`, reached only through `apps/app/src/api/client.ts`):

- **`/analyze`** — the deep, post-take performance report (librosa pitch/onset
  analysis, vibrato/tone metrics, coaching),
- the searchable **library**, and
- the **note-timeline** for a piece (`/scores/{id}/notes`, `/library/.../notes`),
  which is parsed from MusicXML by music21 server-side.

The note timeline is the one subtlety worth calling out: play-along needs it to
grade against, and it is fetched from the server. To keep the play loop usable
offline, a fetched timeline is **cached durably** (`state/scoreCache.ts`, backed by
the Cache Storage API), so a piece practised once replays and grades **offline**
thereafter. The live grading math itself is always on-device — only the *first*
timeline fetch and the *optional* deep report are server round-trips.

(Audio-to-audio comparison against a professional recording used to be a fourth
server-side item, `/compare`. It is gone — see *Compare — parked* below — so no
sizing, rate-limit budget or branch map should account for it.)

Implication (own it, don't hide it): because the timeline, library and `/analyze`
are server-served, a hosted deployment is running a real service for the
**core loop**, not just for optional heavy features — with the attendant
uptime/latency/cost commitment. Pre-parsing bundled starter pieces to timeline JSON
at build time (so they are offline from first launch) is the way to shrink that
dependency for the built-in repertoire.

**Music supply (current reality):** pieces come from the **bundled starter library**,
**external providers**, and three **user upload paths that have shipped**:

- **MusicXML/`.mxl` import** — `POST /library/import` stores the upload as a library
  score owned by that user; it is parsed to a timeline and is gradeable like any other
  piece. This is the replacement for OMR, and it is live.
- **Camera page scans** — the client's scanner (`library/scan/`) produces images/PDF,
  and `PUT/GET/DELETE /library/scans/{id}` syncs that PDF to S3 per account
  (`app/library/scanstore.py`; off unless `TENTACLE_SCAN_BUCKET` is set).
- **Share-sheet PDFs** — a PDF shared into the app (iOS Share Extension or
  "Copy to Tentacle") is pinned locally and read in the pdf.js reader
  (`state/useSharedImport.ts`).

So the server **does** receive user-supplied files — threat-model it that way. What is
still missing is only the photo → *notation* step (see *OMR — parked* below): a scan is
readable and markable, not playable.

## Commercial / Backend Architecture

The backend is intentionally a thin, stateless-per-request FastAPI app in front of
CPU-bound analysis (librosa). The blocking analyses (`/analyze`, `/score/notes`) run
on their own bounded `ThreadPoolExecutor` rather than FastAPI's default 40-thread
pool, so a burst of uploads queues instead of oversubscribing every core with BLAS
threads. The pool is sized by `main._analysis_workers()`: `TENTACLE_ANALYZE_WORKERS`
when set (the ECS task sets 2), else half the container's cgroup CPU quota, else
half `os.cpu_count()` for a bare dev machine — deliberately not the host core count,
which inside a 0.5 vCPU task would admit four analyses onto half a core. `/v1/health`
reports the size as `analysis_workers`. (The pool is per-process — see *Async work
& job records* for the multi-instance caveat.)

Uploads are guarded before they reach any parser: size caps (env-tunable), XXE /
billion-laughs rejection (`<!ENTITY`), `.mxl` zip-bomb decompression bounds, and
path-traversal checks on score ids. CORS **fails closed**: with `TENTACLE_CORS_ORIGINS`
unset it allows only the Capacitor WebView, the packaged web origin and the Vite dev
server (`app/main.py`), never `*`. A hosted deployment still sets an explicit list —
the ECS task does — and a literal `*` is honoured only when asked for on purpose.

## Async work & job records

The one substantial async workload today is **lesson processing** (record → transcribe
→ LLM-summarize). Unlike the old OMR queue (removed — see below), its job **records
are durable**: a `lesson_jobs` **Postgres table** (`apps/server/app/lessons/db.py`,
`apps/server/app/lessons/jobs.py`) holds status/stage/progress/result, indexed by
user and status. So a restart does **not** lose job *state* the way the in-memory OMR
store did.

Known limitation (tracked, not yet closed): the **worker execution, per-user rate
limits, and the analysis pool are still per-process**, so the system is
correct on a single instance but not yet safe to scale horizontally. The production
successor is worker coroutines that lease jobs from the table + a shared store
(Redis/PG) for rate limits and the analysis bound, so multiple instances cooperate.
Until then, run **one backend instance** for the async paths.

## OMR — parked (removed from `main`)

The **server-side** photo/PDF → MusicXML pipeline (`apps/server/app/omr` and the
`/jobs` API) was **removed from `main` in commit `87f7a3a`**. No recogniser runs
anywhere today. Its full design, the reasons it was cut, and the conditions for
reviving it are preserved in [`docs/future/OMR.md`](future/OMR.md).

What the client still has is **not** that pipeline: `apps/app/src/library/scan/` is a
**page scanner** (detect the page, deskew, enhance, encode to JPEG/PDF), not a
recogniser — it produces an image of the music, never notation. The replacement for
"bring your own music" that is actually gradeable is MusicXML/`.mxl` import, which has
shipped (see *Music supply* above).

## Compare — parked (removed from `main`)

"Play against a pro" — upload a take plus a reference recording, align them with
chroma + DTW, report where you diverged — was a working `POST /compare` with no
client UI and no call site anywhere in `apps/app/src`. The `app/compare/` module and
its tests were **removed from `main`**; the design and the feasibility analysis are
kept in [`docs/future/COMPARE.md`](future/COMPARE.md).

Nothing serves that route today, and there is no `apps/app/src/compare/` either, so
`TENTACLE_ANALYZE_MAX_PER_HOUR` budgets exactly one CPU-heavy endpoint (`/analyze`)
and the Karaoke section owns no `compare/` code area.
