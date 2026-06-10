import asyncio

from app.jobs import JobQueue, _default_engine, make_engine
from app.omr.engines import AudiverisEngine, OemerEngine, StubEngine
from app.omr.reconcile import EnsembleEngine
from app.omr.vision import VisionEngine


def _drive(errors_xml, tmp_path, input_path):
    async def run():
        q = JobQueue(
            num_workers=1,
            engine_factory=lambda: StubEngine(errors_xml),
            result_dir=tmp_path,
        )
        await q.start()
        job = q.create("scan.png", input_path=input_path, instrument="violin")
        for _ in range(200):
            current = q.get(job.id)
            if current and current.status in ("done", "error"):
                break
            await asyncio.sleep(0.01)
        await q.stop()
        return q.get(job.id)

    return asyncio.run(run())


def test_queue_runs_real_pipeline_end_to_end(errors_xml, tmp_path, tiny_png_path):
    job = _drive(errors_xml, tmp_path, tiny_png_path)
    assert job.status == "done", job.error
    assert job.engine == "stub"
    assert 2 in job.flagged_measures
    assert job.result_musicxml_url == f"/results/{job.id}.musicxml"
    assert (tmp_path / f"{job.id}.musicxml").exists()
    # Progress was tracked and finished at 100%.
    assert job.progress == 1.0
    assert job.stage == "Done"


def test_job_without_input_errors_cleanly(tmp_path):
    async def run():
        q = JobQueue(num_workers=1, result_dir=tmp_path)
        await q.start()
        job = q.create("noinput.png")  # no input_path
        for _ in range(200):
            current = q.get(job.id)
            if current and current.status in ("done", "error"):
                break
            await asyncio.sleep(0.01)
        await q.stop()
        return q.get(job.id)

    job = asyncio.run(run())
    assert job.status == "error"
    assert "no input" in (job.error or "").lower()


# --- engine selection (run a single engine, e.g. oemer-only) ---


def test_make_engine_maps_names_to_engines():
    assert isinstance(make_engine("oemer"), OemerEngine)
    assert isinstance(make_engine("vision"), VisionEngine)
    assert isinstance(make_engine("audiveris"), AudiverisEngine)
    # default / explicit ensemble / anything unrecognized -> the AI-first ensemble
    assert isinstance(make_engine("ensemble"), EnsembleEngine)
    assert isinstance(make_engine(None), EnsembleEngine)
    assert isinstance(make_engine("nonsense"), EnsembleEngine)


def test_default_engine_honors_env(monkeypatch):
    monkeypatch.setenv("TENTACLE_OMR_ENGINE", "oemer")
    assert isinstance(_default_engine(), OemerEngine)
    monkeypatch.delenv("TENTACLE_OMR_ENGINE", raising=False)
    assert isinstance(_default_engine(), EnsembleEngine)


def test_create_stores_engine_choice(tmp_path):
    async def run():
        q = JobQueue(num_workers=1, engine_factory=lambda: StubEngine("<x/>"), result_dir=tmp_path)
        await q.start()
        job = q.create("scan.png", engine="oemer")
        await q.stop()
        return job

    job = asyncio.run(run())
    assert job.engine_choice == "oemer"
