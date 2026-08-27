"""/analyze hygiene on its error paths: no temp file outlives a refused request, an
empty score is a 400 rather than a 500, and a playlist upload is refused rather
than decoded."""

from __future__ import annotations

import io
import os
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import main

SCORES = Path(__file__).resolve().parent.parent / "scores"

EMPTY_SCORE = b"""<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
  <part id="P1"></part>
</score-partwise>"""

M3U8 = (
    "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n"
    "#EXTINF:10.0,\n/etc/hostname\n#EXT-X-ENDLIST\n"
)


def _post(**kwargs):
    # No `with`: the lifespan's warmup thread makes its own temp WAV, which would show
    # up in the temp tracking below as if the route had leaked it.
    return TestClient(main.app).post("/analyze", **kwargs)


def _tracking_mkstemp(monkeypatch) -> list[str]:
    """Every temp path /analyze creates, so a test can check they were all removed."""
    made: list[str] = []
    real = main.tempfile.mkstemp

    def mkstemp(*a, **k):
        fd, path = real(*a, **k)
        made.append(path)
        return fd, path

    monkeypatch.setattr(main.tempfile, "mkstemp", mkstemp)
    return made


def _left_behind(made: list[str]) -> list[str]:
    return [p for p in made if os.path.exists(p)]


def test_a_413_on_the_recording_does_not_orphan_the_score_temp(monkeypatch):
    made = _tracking_mkstemp(monkeypatch)
    real_read = main._read_upload

    def read_upload(up, max_mb, what):
        if what == "recording":
            raise HTTPException(status_code=413, detail="recording too large")
        return real_read(up, max_mb, what)

    monkeypatch.setattr(main, "_read_upload", read_upload)
    resp = _post(
        files={
            "audio": ("take.wav", io.BytesIO(b"RIFF")),
            "score": ("minuet_g.musicxml", (SCORES / "minuet_g.musicxml").read_bytes()),
        },
    )
    assert resp.status_code == 413
    assert made, "the score temp was created before the recording was refused"
    assert _left_behind(made) == []


def test_an_empty_score_is_a_400_not_a_500(monkeypatch):
    made = _tracking_mkstemp(monkeypatch)
    resp = _post(
        files={
            "audio": ("take.wav", io.BytesIO(b"RIFF")),
            "score": ("empty.musicxml", EMPTY_SCORE),
        },
    )
    assert resp.status_code == 400
    assert _left_behind(made) == []


def test_a_playlist_upload_is_refused_not_decoded(monkeypatch):
    made = _tracking_mkstemp(monkeypatch)
    resp = _post(
        files={"audio": ("take.m4a", io.BytesIO(M3U8.encode()))},
        data={"score_id": "twinkle"},
    )
    assert resp.status_code == 400
    assert "playlist" in resp.json()["detail"].lower()
    assert _left_behind(made) == []
