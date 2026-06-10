"""HTTP-level smoke test of the OMR endpoints.

Uses FastAPI's TestClient and swaps the module-level queue's engine for a
deterministic StubEngine so the upload -> poll -> download contract is exercised
without invoking the heavy oemer model.
"""

import io
import time

from fastapi.testclient import TestClient

from app import main
from app.omr.engines import StubEngine


def test_upload_poll_download_roundtrip(errors_xml, tmp_path, monkeypatch, tiny_png_bytes):
    # Point the shared queue at a stub engine + a temp result dir.
    monkeypatch.setattr(main.queue, "_engine_factory", lambda: StubEngine(errors_xml))
    monkeypatch.setattr(main.queue, "_result_dir", tmp_path)

    with TestClient(main.app) as client:
        # health
        assert client.get("/health").json()["status"] == "ok"

        # upload (a real PNG — the pipeline now preprocesses input for real)
        files = {"file": ("scan.png", io.BytesIO(tiny_png_bytes), "image/png")}
        resp = client.post("/jobs", files=files, data={"instrument": "violin"})
        assert resp.status_code == 200, resp.text
        job_id = resp.json()["id"]

        # poll
        status = "queued"
        for _ in range(200):
            body = client.get(f"/jobs/{job_id}").json()
            status = body["status"]
            if status in ("done", "error"):
                break
            time.sleep(0.01)
        assert status == "done", body
        assert body["engine"] == "stub"
        assert 2 in body["flagged_measures"]

        # download the produced MusicXML
        dl = client.get(f"/results/{job_id}.musicxml")
        assert dl.status_code == 200
        assert "score-partwise" in dl.text

    # missing job -> 404
    with TestClient(main.app) as client:
        assert client.get("/jobs/deadbeef").status_code == 404


def test_unknown_engine_is_rejected(tiny_png_bytes):
    # Validation happens before the job is created, so no engine actually runs.
    with TestClient(main.app) as client:
        files = {"file": ("scan.png", io.BytesIO(tiny_png_bytes), "image/png")}
        resp = client.post("/jobs", files=files, data={"engine": "bogus"})
        assert resp.status_code == 400
        assert "unknown engine" in resp.text.lower()


def test_valid_engine_accepted_without_running_real_engine(monkeypatch, tmp_path, tiny_png_bytes):
    # A valid engine name is accepted; patch make_engine so the worker uses a stub
    # instead of spawning the real oemer/vision/Audiveris for this API-layer test.
    monkeypatch.setattr(main.queue, "_result_dir", tmp_path)
    monkeypatch.setattr("app.jobs.make_engine", lambda name: StubEngine("<score/>"))
    with TestClient(main.app) as client:
        files = {"file": ("scan.png", io.BytesIO(tiny_png_bytes), "image/png")}
        resp = client.post("/jobs", files=files, data={"engine": "oemer"})
        assert resp.status_code == 200, resp.text
