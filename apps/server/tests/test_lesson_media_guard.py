"""A lesson upload can be a script that names other files for ffmpeg to open (an
M3U/HLS playlist, a concat list, an SDP). Both nets from app/media_guard sit on the
lesson path: the signature check at the route, and ffprobe's verdict + the protocol
whitelist on the video strip. No DB needed — these are the pure halves."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from fastapi import HTTPException

from app.lessons import api as lessons_api
from app.lessons.transcribe import TranscriptionError

M3U8 = (
    "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n"
    "#EXTINF:10.0,\n/etc/hostname\n#EXT-X-ENDLIST\n"
).encode()

M4A_HEAD = b"\x00\x00\x00\x1cftypM4A " + b"\x00" * 200


def test_route_refuses_a_playlist_before_any_provider_is_paid():
    with pytest.raises(HTTPException) as excinfo:
        lessons_api._refuse_reference_list(M3U8)
    assert excinfo.value.status_code == 400
    assert "playlist" in excinfo.value.detail


def test_route_lets_a_recording_through():
    lessons_api._refuse_reference_list(M4A_HEAD)


def test_video_strip_refuses_a_playlist_named_like_a_video_without_running_ffmpeg(monkeypatch):
    monkeypatch.setattr(lessons_api.shutil, "which", lambda name: f"/usr/bin/{name}")

    def boom(*a, **k):
        raise AssertionError("ffmpeg/ffprobe must not run on a reference list")

    monkeypatch.setattr(subprocess, "run", boom)
    with pytest.raises(TranscriptionError):
        lessons_api._extract_audio(M3U8, "lesson.mp4")


def test_video_strip_fails_the_job_when_ffprobe_types_the_file_as_a_reference_list(monkeypatch):
    monkeypatch.setattr(lessons_api.shutil, "which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(
        lessons_api, "guard", lambda p, what="": (_ for _ in ()).throw(lessons_api.UnsafeMediaError("concat"))
    )
    with pytest.raises(TranscriptionError):
        lessons_api._extract_audio(M4A_HEAD, "lesson.mov")


def test_video_strip_pins_ffmpeg_to_the_file_protocol(monkeypatch):
    monkeypatch.setattr(lessons_api.shutil, "which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(lessons_api, "guard", lambda p, what="": {})
    argv: list[list[str]] = []

    def fake_run(args, **kwargs):
        argv.append(list(args))
        Path(args[-1]).write_bytes(b"aac-bytes")  # the strip's output file
        return subprocess.CompletedProcess(args, 0, b"", b"")

    monkeypatch.setattr(subprocess, "run", fake_run)
    out, name = lessons_api._extract_audio(M4A_HEAD, "lesson.mp4")
    assert (out, name) == (b"aac-bytes", "lesson.m4a")
    assert argv and argv[0][0] == "ffmpeg"
    i = argv[0].index("-protocol_whitelist")
    assert argv[0][i + 1] == "file,crypto,data"
    assert i < argv[0].index("-i")  # an INPUT option: must precede the input path


def test_non_video_uploads_never_touch_ffmpeg(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("ffmpeg must not run for an audio upload")

    monkeypatch.setattr(subprocess, "run", boom)
    assert lessons_api._extract_audio(M4A_HEAD, "lesson.m4a") == (M4A_HEAD, "lesson.m4a")
