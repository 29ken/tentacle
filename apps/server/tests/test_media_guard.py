"""ffmpeg only ever reads the upload it was handed (app/media_guard.py)."""

from __future__ import annotations

import io
import shutil
import wave

import pytest

from app.media_guard import (
    UnsafeMediaError,
    ensure_not_referencing,
    guard,
    is_referencing_format,
    looks_like_reference_list,
)

M3U8 = (
    "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n"
    "#EXTINF:10.0,\n/etc/hostname\n#EXT-X-ENDLIST\n"
)


def test_reference_list_demuxers_are_refused():
    for name in ("hls", "applehttp", "concat", "hls,applehttp", "image2", "sdp"):
        assert is_referencing_format(name), name


def test_what_a_phone_records_passes():
    for name in ("mov,mp4,m4a,3gp,3g2,mj2", "matroska,webm", "wav", "aac", "mp3", "ogg", None, ""):
        assert not is_referencing_format(name), name


def test_the_playlist_is_recognised_from_its_bytes_before_any_probe():
    assert looks_like_reference_list(M3U8.encode())
    assert looks_like_reference_list(b"\xef\xbb\xbf#EXTM3U\n")  # BOM'd
    assert looks_like_reference_list(b"ffconcat version 1.0\nfile /etc/passwd\n")
    assert looks_like_reference_list(b"v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n")


MPD = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">\n'
    "  <BaseURL>file:///tmp/seg.m4a</BaseURL>\n</MPD>\n"
)


def test_a_dash_manifest_is_recognised_from_its_bytes_before_any_probe(tmp_path, monkeypatch):
    """`dash` was on the demuxer list but had no byte signature, so an .mpd reached
    ffprobe — which opens the segments a manifest names in order to type it. That is
    the nested open the signature net exists to prevent, one line above the net that
    would have caught it. No audio container starts with `<`."""
    assert looks_like_reference_list(MPD.encode())
    assert looks_like_reference_list(b"\xef\xbb\xbf<MPD>")  # BOM'd, no declaration
    assert looks_like_reference_list(b"<smil>")  # any XML playlist, not just DASH
    probed: list[str] = []
    monkeypatch.setattr("app.media_guard.probe", lambda p, **k: probed.append(p) or {})
    manifest = tmp_path / "take.mpd"
    manifest.write_text(MPD)
    with pytest.raises(UnsafeMediaError):
        guard(str(manifest))
    assert probed == []


def test_real_recordings_do_not_look_like_reference_lists():
    for head in (b"RIFF\x00\x00\x00\x00WAVEfmt ", b"\x00\x00\x00\x1cftypM4A ", b"OggS", b"fLaC", b"ID3\x04", b"\x1aE\xdf\xa3"):
        assert not looks_like_reference_list(head), head


def test_ensure_not_referencing_raises_the_distinct_error():
    with pytest.raises(UnsafeMediaError):
        ensure_not_referencing({"format": {"format_name": "hls,applehttp"}})
    ensure_not_referencing({"format": {"format_name": "wav"}})
    ensure_not_referencing({})


def test_guard_refuses_a_playlist_named_like_a_recording_without_probing(tmp_path, monkeypatch):
    probed: list[str] = []
    monkeypatch.setattr("app.media_guard.probe", lambda p, **k: probed.append(p) or {})
    playlist = tmp_path / "take.m4a"
    playlist.write_text(M3U8)
    with pytest.raises(UnsafeMediaError):
        guard(str(playlist))
    assert probed == []  # never even handed to ffprobe


def test_guard_refuses_what_ffprobe_types_as_a_reference_list(tmp_path, monkeypatch):
    monkeypatch.setattr("app.media_guard.probe", lambda p, **k: {"format": {"format_name": "concat"}})
    f = tmp_path / "take.m4a"
    f.write_bytes(b"\x00" * 64)
    with pytest.raises(UnsafeMediaError):
        guard(str(f))


@pytest.mark.skipif(shutil.which("ffprobe") is None, reason="ffprobe not installed")
def test_guard_passes_a_real_wav_and_reports_its_rate(tmp_path):
    path = tmp_path / "take.wav"
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(44100)
        w.writeframes(b"\x00\x00" * 4410)
    info = guard(str(path))
    assert info["format"]["format_name"] == "wav"
    assert info["streams"][0]["sample_rate"] == "44100"


def test_guard_tolerates_an_unreadable_path(monkeypatch):
    monkeypatch.setattr("app.media_guard.probe", lambda p, **k: {})
    guard("/nonexistent/take.m4a")  # ffmpeg will fail on it next; not this layer's call


def test_bytes_io_signature_check_is_cheap_on_a_big_file():
    # Only the head is read — the check must not scale with the upload.
    head = io.BytesIO(b"RIFF" + b"\x00" * (50 * 1024 * 1024)).read(512)
    assert not looks_like_reference_list(head)
