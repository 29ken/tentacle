"""Tentacle backend API.

Endpoints:
  GET  /health                       -> liveness + version
  POST /jobs                         -> upload an image/PDF, enqueue an OMR job
  GET  /jobs/{job_id}                -> poll job status/result
  GET  /results/{job_id}.musicxml    -> download the produced MusicXML
  GET  /scores                       -> built-in library pieces (for scoring)
  POST /analyze                      -> upload a recording (+ score) -> performance report

Heavy/off-device work lives here: OMR (Phase 1) and score-based intonation
scoring (Phase 4, adapted from github.com/29ken/main-tentacles). The live tuner,
pitch detection, practice, and playback all run on-device.
"""

from __future__ import annotations

import logging
import os
import shutil
import tempfile
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

from . import __version__
from .jobs import ENGINE_CHOICES, UPLOAD_DIR, JobQueue
from .library.api import router as library_router
from .library.providers import get_provider
from .library.titles import normalize_title
from .scoring import analyze_audio, build_report, detect_onsets, get_tempo_bpm, parse_score

queue = JobQueue(num_workers=2)

# Built-in, public-domain library pieces available for scoring.
SCORES_DIR = Path(__file__).resolve().parent.parent / "scores"


def _setup_logging() -> None:
    """Make our OMR progress logs visible alongside uvicorn's output."""
    omr_log = logging.getLogger("tentacle")
    omr_log.setLevel(logging.INFO)
    if not omr_log.handlers and not logging.getLogger().handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        omr_log.addHandler(handler)
    omr_log.propagate = True


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _setup_logging()
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    await queue.start()
    yield
    await queue.stop()


app = FastAPI(title="Tentacle API", version=__version__, lifespan=lifespan)

# Dev CORS: allow the Vite dev server and Capacitor/Tauri WebViews.
# Tighten to explicit origins before production.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Searchable sheet-music library (PDMX + future providers).
app.include_router(library_router)


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str


class JobResponse(BaseModel):
    id: str
    status: str
    stage: str | None = None
    progress: float = 0.0
    result_musicxml_url: str | None = None
    flagged_measures: list[int] = []
    engine: str | None = None
    error: str | None = None


@app.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(status="ok", service="tentacle-api", version=__version__)


@app.post("/jobs", response_model=JobResponse)
async def create_job(
    file: UploadFile = File(...),
    instrument: str | None = Form(default=None),
    engine: str | None = Form(default=None),
) -> JobResponse:
    """Accept a sheet-music image/PDF and enqueue an OMR job.

    ``engine`` selects the OMR engine: ``ensemble`` (default, AI vision + oemer +
    Audiveris), or a single engine to run in isolation — ``oemer``, ``vision``,
    or ``audiveris``. Singles run without the AI repair layer (a pure run).
    """
    if engine is not None and engine not in ENGINE_CHOICES:
        raise HTTPException(
            status_code=400,
            detail=f"unknown engine '{engine}'. Choose one of: {', '.join(ENGINE_CHOICES)}.",
        )
    original = Path(file.filename or "upload").name
    suffix = Path(original).suffix or ".png"
    # Write the upload to a unique file BEFORE enqueueing, so a worker can never
    # pick the job up before its input exists.
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(suffix=suffix, dir=str(UPLOAD_DIR))
    dest = Path(tmp_name)
    with open(fd, "wb") as out:
        shutil.copyfileobj(file.file, out)
    job = queue.create(filename=original, input_path=dest, instrument=instrument, engine=engine)
    return JobResponse(**job.to_dict())


@app.get("/jobs/{job_id}", response_model=JobResponse)
async def get_job(job_id: str) -> JobResponse:
    job = queue.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="job not found")
    return JobResponse(**job.to_dict())


@app.get("/results/{job_id}.musicxml")
async def get_result(job_id: str) -> FileResponse:
    path = queue.result_path(job_id)
    if not path.exists():
        raise HTTPException(status_code=404, detail="result not ready")
    return FileResponse(
        path, media_type="application/vnd.recordare.musicxml+xml", filename=path.name
    )


# --- Score-based scoring (Phase 4) -----------------------------------------

def _score_path_for_id(score_id: str) -> Path:
    for ext in (".musicxml", ".xml"):
        path = SCORES_DIR / f"{score_id}{ext}"
        if path.is_file():
            return path
    raise HTTPException(status_code=404, detail=f"no score with id '{score_id}'")


@app.get("/scores")
def list_scores() -> dict:
    """List the built-in library pieces (every .musicxml in scores/)."""
    items = []
    if SCORES_DIR.is_dir():
        for path in sorted(SCORES_DIR.glob("*.musicxml")) + sorted(SCORES_DIR.glob("*.xml")):
            score_id = path.stem
            try:
                real_notes = [n for n in parse_score(str(path)) if not n.is_rest]
                items.append(
                    {
                        "id": score_id,
                        "title": normalize_title(score_id.replace("_", " ").title()),
                        "tempo_bpm": get_tempo_bpm(str(path)),
                        "note_count": len(real_notes),
                    }
                )
            except Exception:
                continue  # a broken score file shouldn't take down the list
    return {"scores": items}


@app.get("/scores/{score_id}/notes")
def score_notes(score_id: str) -> dict:
    """A built-in piece's note timeline (ExpectedNote[]) + tempo.

    Parallels ``/library/{source}/{id}/notes`` so the on-device live play-along
    (Phase 4, SmartMusic-style real-time scoring) can run against the built-in
    library too, not just searchable library scores.
    """
    path = _score_path_for_id(score_id)
    return {
        "tempo_bpm": get_tempo_bpm(str(path)),
        "notes": [asdict(n) for n in parse_score(str(path))],
    }


@app.post("/analyze")
def analyze(
    audio: UploadFile = File(...),
    score_id: str | None = Form(None),
    score: UploadFile | None = File(None),
    library_source: str | None = Form(None),
    library_id: str | None = Form(None),
    tuning_a: float = Form(440.0),
    expressive: bool = Form(False),
) -> dict:
    """Score a recording against a score from any source.

    The score comes from exactly one of: ``score_id`` (built-in piece),
    ``library_source``+``library_id`` (the searchable library, e.g. PDMX), or an
    uploaded ``score`` file. ``tuning_a`` is the player's reference pitch (e.g. 442);
    ``expressive=True`` grades with string-player sharp-leniency (still reporting
    true cents).

    Defined as a sync endpoint so FastAPI runs the (blocking) librosa analysis in
    its threadpool instead of stalling the event loop.
    """
    if not score_id and score is None and not (library_source and library_id):
        raise HTTPException(
            status_code=400,
            detail="provide a score_id, a library_source+library_id, or upload a score file.",
        )

    temp_score_path: str | None = None
    if library_source and library_id:
        provider = get_provider(library_source)
        if provider is None:
            raise HTTPException(404, f"unknown library source '{library_source}'")
        lib_path = provider.musicxml_path(f"{library_source}:{library_id}")
        if lib_path is None:
            raise HTTPException(404, "library score not found")
        score_path = str(lib_path)
    elif score is not None:
        fd, temp_score_path = tempfile.mkstemp(suffix=".musicxml")
        with os.fdopen(fd, "wb") as f:
            f.write(score.file.read())
        score_path = temp_score_path
    else:
        score_path = str(_score_path_for_id(score_id))  # type: ignore[arg-type]

    audio_suffix = Path(audio.filename or "").suffix or ".wav"
    fd, audio_path = tempfile.mkstemp(suffix=audio_suffix)
    with os.fdopen(fd, "wb") as f:
        f.write(audio.file.read())

    try:
        bpm = get_tempo_bpm(score_path)
        expected = parse_score(score_path)
        points = analyze_audio(audio_path)
        onsets = detect_onsets(audio_path)
        report = build_report(expected, bpm, points, onsets, tuning_a, expressive)
        return asdict(report)
    except Exception as e:  # noqa: BLE001 - surface analysis failures to the client
        raise HTTPException(status_code=500, detail=f"analysis failed: {e}")
    finally:
        for p in (audio_path, temp_score_path):
            if p and os.path.exists(p):
                os.remove(p)
