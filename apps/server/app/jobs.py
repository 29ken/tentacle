"""In-memory async job queue (Phase 1: now runs the real OMR pipeline).

Mirrors the production design from docs/ARCHITECTURE.md → Job-queue design: a client
uploads an image/PDF, a worker pool processes it asynchronously, the client
polls for the result. Here the queue is an asyncio.Queue and the store is a
dict; in production these become a real queue (Upstash/SQS) + workers (Modal) +
DB + object storage.

The worker now invokes ``app.omr.pipeline.run_pipeline`` (oemer engine by
default) instead of a stub. The pipeline is blocking/CPU-bound, so it runs in a
thread via ``asyncio.to_thread`` to keep the event loop responsive.
"""

from __future__ import annotations

import asyncio
import os
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from .omr.engines import AudiverisEngine, OemerEngine, OmrEngine
from .omr.pipeline import run_pipeline
from .omr.reconcile import EnsembleEngine
from .omr.remote import RemoteOmrEngine
from .omr.vision import VisionEngine

# Selectable OMR engines. "ensemble" is the AI-first default (remote API if a key
# is set, else vision, + oemer/Audiveris cross-check); the singles let you run one
# engine in isolation to compare accuracy — e.g. "oemer" for a pure, no-AI run, or
# "remote" for a commercial OMR API.
ENGINE_CHOICES = ("ensemble", "remote", "vision", "oemer", "audiveris")

# These modes keep the Claude repair layer; pure deterministic singles
# (oemer/audiveris) run without any AI. Drives enable_repair in the pipeline.
_AI_CHOICES = {"", "ensemble", "remote", "vision"}


def make_engine(name: str | None) -> OmrEngine:
    """Build an OMR engine by name. Unknown / empty -> the AI-first ensemble.

    Used both for the server default (TENTACLE_OMR_ENGINE) and per-request
    selection (the ``engine`` field on POST /jobs).
    """
    key = (name or "").strip().lower()
    if key == "oemer":
        return OemerEngine()
    if key == "vision":
        return VisionEngine()
    if key == "audiveris":
        return AudiverisEngine()
    if key == "remote":
        return RemoteOmrEngine()
    # default / "ensemble" / anything unrecognized — commercial API first (if a key
    # is configured), then Claude vision, with oemer/Audiveris as cross-checks.
    return EnsembleEngine([RemoteOmrEngine(), VisionEngine(), OemerEngine(), AudiverisEngine()])


def _default_engine() -> OmrEngine:
    """Server default engine, overridable with TENTACLE_OMR_ENGINE=remote|oemer|…

    The ensemble leads with the remote commercial API when its key is set, then
    Claude vision, with oemer/Audiveris as cross-checks; each member self-disables
    when unavailable. Set TENTACLE_OMR_ENGINE=oemer for a pure oemer-only run.
    """
    return make_engine(os.environ.get("TENTACLE_OMR_ENGINE"))


JobStatus = Literal["queued", "processing", "done", "error"]

# Where uploads land and where results are written. Both are git-ignored.
SERVER_ROOT = Path(__file__).resolve().parent.parent
UPLOAD_DIR = SERVER_ROOT / "_uploads"
RESULT_DIR = SERVER_ROOT / "_results"


@dataclass
class OmrJob:
    id: str
    filename: str
    input_path: str | None = None
    instrument: str | None = None
    engine_choice: str | None = None  # requested engine (None -> queue default)
    status: JobStatus = "queued"
    stage: str | None = None
    progress: float = 0.0
    result_musicxml_url: str | None = None
    flagged_measures: list[int] = field(default_factory=list)
    engine: str | None = None
    error: str | None = None

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "status": self.status,
            "stage": self.stage,
            "progress": round(self.progress, 3),
            "result_musicxml_url": self.result_musicxml_url,
            "flagged_measures": self.flagged_measures,
            "engine": self.engine,
            "error": self.error,
        }


class JobQueue:
    """A tiny asyncio-backed queue + worker pool, in-memory.

    ``engine_factory`` lets callers inject the OMR engine (tests pass a
    StubEngine; production uses the default oemer engine). It's a factory so each
    job gets a fresh engine instance.
    """

    def __init__(
        self,
        num_workers: int = 2,
        engine_factory: Callable[[], OmrEngine] | None = None,
        result_dir: Path | str = RESULT_DIR,
    ) -> None:
        self._store: dict[str, OmrJob] = {}
        # Created in start() so it binds to the running event loop — important
        # when the app (and its lifespan) is restarted, e.g. across tests.
        self._queue: asyncio.Queue[str] | None = None
        self._num_workers = num_workers
        self._workers: list[asyncio.Task[None]] = []
        self._engine_factory: Callable[[], OmrEngine] = engine_factory or _default_engine
        self._result_dir = Path(result_dir)
        self._result_dir.mkdir(parents=True, exist_ok=True)

    async def start(self) -> None:
        self._queue = asyncio.Queue()
        self._workers = [
            asyncio.create_task(self._worker(i)) for i in range(self._num_workers)
        ]

    async def stop(self) -> None:
        for task in self._workers:
            task.cancel()
        for task in self._workers:
            try:
                await task
            except asyncio.CancelledError:
                pass
        self._workers.clear()

    def create(
        self,
        filename: str,
        input_path: str | Path | None = None,
        instrument: str | None = None,
        engine: str | None = None,
    ) -> OmrJob:
        if self._queue is None:
            raise RuntimeError("JobQueue.start() must be called before create()")
        job = OmrJob(
            # Unguessable id: results (/results/{id}.musicxml) and status are served
            # by id alone with no per-user auth, so the id IS the access token. A
            # 48-bit uuid4 prefix was brute-forceable; this is ~128 bits, URL-safe.
            id=secrets.token_urlsafe(16),
            filename=filename,
            input_path=str(input_path) if input_path else None,
            instrument=instrument,
            engine_choice=engine,
        )
        self._store[job.id] = job
        self._queue.put_nowait(job.id)
        return job

    def get(self, job_id: str) -> OmrJob | None:
        return self._store.get(job_id)

    def result_path(self, job_id: str) -> Path:
        return self._result_dir / f"{job_id}.musicxml"

    async def _worker(self, worker_id: int) -> None:
        while True:
            job_id = await self._queue.get()
            job = self._store.get(job_id)
            if job is None:
                self._queue.task_done()
                continue
            try:
                await self._process(job)
            except Exception as exc:  # noqa: BLE001 - surface any failure as job error
                job.status = "error"
                job.error = f"{type(exc).__name__}: {exc}"
            finally:
                self._queue.task_done()

    async def _process(self, job: OmrJob) -> None:
        """Run the real OMR pipeline for one job."""
        job.status = "processing"
        job.stage = "Starting"
        if not job.input_path:
            raise ValueError("job has no input image/PDF to process")

        # Pipeline runs in a worker thread; this callback (invoked from that
        # thread) just mutates the job's stage/progress — safe to read via polling.
        def on_progress(stage: str, frac: float | None) -> None:
            job.stage = stage
            if frac is not None:
                job.progress = frac

        # Per-request engine override (e.g. "oemer" for a pure run); else the
        # queue default. A single deterministic engine runs without AI repair.
        if job.engine_choice:
            engine = make_engine(job.engine_choice)
        else:
            engine = self._engine_factory()
        enable_repair = (job.engine_choice or "").strip().lower() in _AI_CHOICES

        out_path = self.result_path(job.id)
        # The pipeline (oemer subprocess + music21) is blocking — offload it.
        result = await asyncio.to_thread(
            run_pipeline,
            job.input_path,
            engine,
            job.instrument,
            out_path,
            on_progress,
            enable_repair,
        )
        job.flagged_measures = result.flagged_measures
        job.engine = result.engine
        job.result_musicxml_url = f"/results/{job.id}.musicxml"
        job.stage = "Done"
        job.progress = 1.0
        job.status = "done"
