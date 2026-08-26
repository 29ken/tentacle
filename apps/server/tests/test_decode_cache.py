"""The decoded-audio cache must let every stage of one analysis share a SINGLE
decode. A phone .m4a decode is a ~200 ms ffmpeg subprocess; before the shared
cache, the trim path plus the two untrimmed readers (leading_silence_ms,
audio_quality) each ran it, tripling the decode cost per /analyze. These tests
lock in the dedup and prove the untrimmed readers still return correct values."""
from __future__ import annotations

import os
import tempfile

import numpy as np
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
