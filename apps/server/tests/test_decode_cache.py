"""The decoded-audio cache must let every stage of one analysis share a SINGLE
decode. A phone .m4a decode is a ~200 ms ffmpeg subprocess; before the shared
cache, the trim path plus the two untrimmed readers (leading_silence_ms,
audio_quality) each ran it, tripling the decode cost per /analyze. These tests
lock in the dedup and prove the untrimmed readers still return correct values."""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile

import numpy as np
import pytest
import soundfile as sf

from app.scoring import audio_pipeline as ap


def _write_take(path: str, sr: int = 48000, lead_s: float = 0.4, tone_s: float = 2.0) -> None:
    """A take with `lead_s` of silence then an A4 tone, like a real recording."""
    lead = np.zeros(int(sr * lead_s), dtype=np.float32)
    t = np.arange(int(sr * tone_s)) / sr
    tone = (0.2 * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)
    sf.write(path, np.concatenate([lead, tone]), sr)


def _count_decodes(monkeypatch):
    calls: list[str] = []
    orig = ap._read_audio

    def counting(path):
        calls.append(path)
        return orig(path)

    monkeypatch.setattr(ap, "_read_audio", counting)
    return calls


def test_analysis_stages_share_one_decode(monkeypatch, tmp_path):
    wav = str(tmp_path / "take.wav")
    _write_take(wav)
    calls = _count_decodes(monkeypatch)

    ap.clear_decoded_audio_cache()
    # The three stages of /analyze that each read the file.
    ap.load_trimmed(wav)
    ap.leading_silence_ms(wav)
    ap.audio_quality(wav)

    assert len(calls) == 1, f"expected 1 shared decode, got {len(calls)}"


def test_cache_clear_forces_redecode(monkeypatch, tmp_path):
    wav = str(tmp_path / "take.wav")
    _write_take(wav)
    calls = _count_decodes(monkeypatch)

    ap.clear_decoded_audio_cache()
    ap.load_trimmed(wav)
    assert len(calls) == 1
    ap.clear_decoded_audio_cache()  # e.g. the endpoint's finally: between requests
    ap.load_trimmed(wav)
    assert len(calls) == 2


def test_edited_file_redecodes_via_mtime(monkeypatch, tmp_path):
    wav = str(tmp_path / "take.wav")
    _write_take(wav, tone_s=2.0)
    calls = _count_decodes(monkeypatch)

    ap.clear_decoded_audio_cache()
    ap.load_trimmed(wav)
    assert len(calls) == 1
    # Rewrite with a bumped mtime → the (path, mtime) key changes → re-decode.
    _write_take(wav, tone_s=3.0)
    os.utime(wav, (os.path.getmtime(wav) + 5, os.path.getmtime(wav) + 5))
    ap.load_trimmed(wav)
    assert len(calls) == 2


def test_untrimmed_readers_still_correct(tmp_path):
    """The shared cache must not change what leading_silence_ms / audio_quality
    report: leading silence reflects the real front pad, quality flags a clean
    take as fine."""
    wav = str(tmp_path / "take.wav")
    _write_take(wav, lead_s=0.4, tone_s=2.0)
    ap.clear_decoded_audio_cache()

    lead = ap.leading_silence_ms(wav)
    assert 300.0 < lead < 500.0, lead  # ~400 ms of leading silence
    assert ap.audio_quality(wav) == []  # a clean 0.2-amplitude tone: no warnings

    # leading_silence_ms equals what a standalone trim of a fresh decode gives.
    import librosa

    y, sr = ap._read_audio(wav)
    _, idx = librosa.effects.trim(y, top_db=ap.SILENCE_TOP_DB)
    assert lead == float(idx[0]) / sr * 1000.0


def test_empty_audio_is_safe(monkeypatch, tmp_path):
    """A zero-sample decode must not crash the cache or the readers."""
    monkeypatch.setattr(ap, "_read_audio", lambda _p: (np.zeros(0, dtype=np.float32), 48000))
    wav = str(tmp_path / "empty.wav")
    _write_take(wav)  # real file so getmtime works
    ap.clear_decoded_audio_cache()
    assert ap.leading_silence_ms(wav) == 0.0
    assert ap.audio_quality(wav) == ["The recording is empty."]
    trimmed, _sr = ap.load_trimmed(wav)
    assert trimmed.size == 0


def test_soundfile_tier_caps_decode_at_the_source(monkeypatch, tmp_path):
    """The duration cap must bound what sf.read DECODES, not just slice afterwards —
    a small FLAC advertising billions of frames would otherwise materialise fully."""
    monkeypatch.setattr(ap, "MAX_DECODE_SECONDS", 1)
    wav = str(tmp_path / "long.wav")
    _write_take(wav, sr=48000, lead_s=0.0, tone_s=3.0)
    y, sr = ap._read_audio(wav)
    assert sr == 48000
    assert len(y) <= 48000  # 1s cap on a 3s file


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None,
    reason="ffmpeg/ffprobe not installed",
)
def test_ffmpeg_tier_clamps_an_absurd_declared_rate(monkeypatch, tmp_path):
    """A container may DECLARE any sample rate (AAC's explicit-frequency field is 24
    bits). ffprobe reports it verbatim, so an unclamped `-ar` would ask ffmpeg to
    resample the whole take to it — 16 MHz × 600 s × 4 B ≈ 38 GB → OOM. The ffmpeg
    tier must pin the rate to an audio-sane band, so the decode stays bounded."""
    import app.media_guard as mg

    src = str(tmp_path / "take.m4a")  # libsndfile can't open M4A → the ffmpeg tier runs
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
         "-t", "1", "-c:a", "aac", "-b:a", "8k", src, "-y"],
        check=True,
    )
    # Stand in for a probe that reports a 2 MHz stream; the real file is 44.1 kHz.
    monkeypatch.setattr(
        mg, "guard",
        lambda p, *a, **k: {"streams": [{"sample_rate": "2000000"}],
                            "format": {"format_name": "mov,mp4,m4a"}},
    )
    monkeypatch.setattr(ap, "MAX_DECODE_SECONDS", 2)
    y, sr = ap._ffmpeg_decode(src)
    assert sr == 48000  # clamped, NOT the declared 2 MHz
    # 2 MHz × 2 s = 4 M samples if honoured; a clamped decode is ~48 k/s of real audio.
    assert y.size <= 48000 * 2 + 48000  # a couple of seconds at 48 k, resampler slack


def test_ffmpeg_tier_times_out_without_leaking_to_librosa(monkeypatch, tmp_path):
    """A decode that grinds must be refused (UnsafeMediaError), not retried through the
    un-pinned librosa/audioread fallback — and _read_audio must not swallow it."""
    import app.media_guard as mg

    f = str(tmp_path / "take.m4a")
    with open(f, "wb") as fh:
        fh.write(b"\x00" * 64)
    monkeypatch.setattr(mg, "guard", lambda p, *a, **k: {"streams": [{"sample_rate": "48000"}]})
    monkeypatch.setattr(shutil, "which", lambda _name: "/usr/bin/ffmpeg")  # pretend present

    def slow_run(*_a, **_k):
        raise subprocess.TimeoutExpired(cmd="ffmpeg", timeout=1)

    monkeypatch.setattr(subprocess, "run", slow_run)
    with pytest.raises(ap.UnsafeMediaError):
        ap._ffmpeg_decode(f)


def test_a_file_the_pinned_ffmpeg_refused_gets_no_unpinned_retry(monkeypatch, tmp_path):
    """The last-resort librosa tier spawns audioread's own ffmpeg — no protocol
    whitelist, no timeout. It exists for a box with no ffmpeg at all; on a box that has
    one, a file ffmpeg ran on and refused (a manifest whose probe failed and whose
    demux then failed, a container it will not open) used to fall through and be
    opened a second time without the guards."""
    f = str(tmp_path / "take.mpd")
    with open(f, "wb") as fh:
        fh.write(b"\x00" * 64)
    loaded: list[str] = []
    monkeypatch.setattr(ap.librosa, "load", lambda p, **k: loaded.append(p) or ((), 0))

    def refused(_path):
        raise RuntimeError("ffmpeg decode failed (rc=1): Invalid data found")

    monkeypatch.setattr(ap, "_ffmpeg_decode", refused)
    with pytest.raises(RuntimeError):
        ap._read_audio(f)
    assert loaded == []  # never handed to audioread


def test_only_a_missing_ffmpeg_sends_a_take_to_librosa(monkeypatch, tmp_path):
    """Both outcomes of the REAL ffmpeg tier, on one file, through _read_audio: the
    binary being absent is the one signal that may reach librosa, and the binary
    running and refusing the file must not. Stubbing _ffmpeg_decode with the
    exception class by hand cannot tell the two apart — a catch-all in _read_audio
    sends every failure to librosa and the absence half passes for the wrong
    reason — so this drives the tier's own which()/run() seams instead."""
    import app.media_guard as mg

    f = str(tmp_path / "take.m4a")
    with open(f, "wb") as fh:
        fh.write(b"\x00" * 64)
    loaded: list[str] = []
    monkeypatch.setattr(
        ap.librosa, "load", lambda p, **k: loaded.append(p) or (np.zeros(10, dtype=np.float32), 8000)
    )

    # No ffmpeg on the box: the last-resort tier is the only decoder left.
    monkeypatch.setattr(shutil, "which", lambda _name: None)
    y, sr = ap._read_audio(f)
    assert loaded == [f]
    assert sr == 8000 and y.size == 10

    # ffmpeg is present, probed the file, and refused to decode it (rc=1). The same
    # binary under audioread would refuse it again; the retry could only add the
    # unguarded open.
    monkeypatch.setattr(shutil, "which", lambda _name: "/usr/bin/ffmpeg")
    monkeypatch.setattr(mg, "guard", lambda p, *a, **k: {"streams": [{"sample_rate": "48000"}]})
    monkeypatch.setattr(
        subprocess, "run",
        lambda *a, **k: subprocess.CompletedProcess(
            a[0], returncode=1, stdout=b"", stderr=b"Invalid data found when processing input"
        ),
    )
    with pytest.raises(RuntimeError, match="ffmpeg decode failed"):
        ap._read_audio(f)
    assert loaded == [f]  # the refusal never reached audioread
