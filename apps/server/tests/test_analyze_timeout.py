"""503-on-timeout for the CPU-bound audio endpoints.

A wedged/overloaded analysis must shed load with a 503 instead of hanging the
request; a normal (fast) analysis must be unaffected. We drive /compare because
it needs no MusicXML — just two audio uploads and a monkeypatched
compare_recordings standing in for the blocking librosa/DTW work.
"""
from __future__ import annotations

import io
import time
from dataclasses import dataclass

from fastapi.testclient import TestClient

from app import main


@dataclass
class _Report:
    overall: float


def _files() -> dict:
    return {
        "audio": ("a.wav", io.BytesIO(b"junk")),
        "reference": ("b.wav", io.BytesIO(b"junk")),
    }


def test_over_timeout_returns_503_not_a_hang(monkeypatch):
    monkeypatch.setattr(main, "ANALYZE_TIMEOUT_S", 0.05)
    # Fake analysis that runs far longer than the timeout.
    monkeypatch.setattr(
        main, "compare_recordings", lambda *a, **k: time.sleep(1.5) or _Report(1.0)
    )
    client = TestClient(main.app)
    started = time.monotonic()
    resp = client.post("/compare", files=_files())
    elapsed = time.monotonic() - started
    assert resp.status_code == 503
    assert "too long" in resp.json()["detail"].lower()
    # Returned on the timeout, not after the full 1.5s of (still-running) work.
    assert elapsed < 1.0


def test_normal_request_unaffected(monkeypatch):
    monkeypatch.setattr(main, "ANALYZE_TIMEOUT_S", 5.0)
    monkeypatch.setattr(main, "compare_recordings", lambda *a, **k: _Report(0.9))
    client = TestClient(main.app)
    resp = client.post("/compare", files=_files())
    assert resp.status_code == 200
    assert resp.json() == {"overall": 0.9}
