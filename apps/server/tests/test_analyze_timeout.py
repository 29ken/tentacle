"""503-on-timeout for the CPU-bound analysis endpoints.

A wedged/overloaded analysis must shed load with a 503 instead of hanging the
request; a normal (fast) analysis must be unaffected. We drive /score/notes
because it needs no audio — just one MusicXML upload and a monkeypatched
list_parts standing in for the blocking music21 work.
"""
from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from app import main

SCORES = Path(__file__).resolve().parent.parent / "scores"


def _files() -> dict:
    return {"score": ("minuet_g.musicxml", (SCORES / "minuet_g.musicxml").read_bytes())}


def test_over_timeout_returns_503_not_a_hang(monkeypatch):
    monkeypatch.setattr(main, "ANALYZE_TIMEOUT_S", 0.05)
    # Fake analysis that runs far longer than the timeout.
    monkeypatch.setattr(main, "list_parts", lambda *a, **k: time.sleep(1.5) or [])
    client = TestClient(main.app)
    started = time.monotonic()
    resp = client.post("/score/notes", files=_files())
    elapsed = time.monotonic() - started
    assert resp.status_code == 503
    assert "too long" in resp.json()["detail"].lower()
    # Returned on the timeout, not after the full 1.5s of (still-running) work.
    assert elapsed < 1.0


def test_normal_request_unaffected(monkeypatch):
    monkeypatch.setattr(main, "ANALYZE_TIMEOUT_S", 5.0)
    client = TestClient(main.app)
    resp = client.post("/score/notes", files=_files())
    assert resp.status_code == 200
    assert "notes" in resp.json()
