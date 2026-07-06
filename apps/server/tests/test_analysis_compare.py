"""Tests for the richer analysis, swappable pitch engine, and DTW comparison.

Covers the additive Phase-4 report enrichment (vibrato / steadiness / tendency /
recommendations), the optional CREPE engine selection (self-disabling), and the
Phase-5 audio-to-audio comparison (chroma + DTW).
"""

import os
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from app.compare import compare_recordings
from app.scoring import (
    ChordAnalyzer,
    NoteMetrics,
    active_engine,
    analyze_audio,
    analyze_audio_tracks,
    attach_note_metrics,
    build_analysis,
    build_report,
    detect_onsets,
    get_tempo_bpm,
    parse_score,
)
from app.scoring.pitch_detectors import _swiftf0_available, selected_engine

SCORES = Path(__file__).resolve().parent.parent / "scores"
SR = 22050


def _synth_notes(expected, bpm, sr=SR, cents_bias=0.0, vibrato_hz=0.0, count=24) -> np.ndarray:
    """Render the first ``count`` expected notes to sines, optionally biased + vibrato'd."""
    spb = 60.0 / bpm
    chunks = []
    for n in expected[:count]:
        ns = int(n.duration_beats * spb * sr)
        if n.is_rest or n.target_hz <= 0:
            chunks.append(np.zeros(ns, dtype=np.float64))
            continue
        t = np.arange(ns) / sr
        hz = n.target_hz * (2 ** (cents_bias / 1200.0))
        dur = ns / sr
        vib = (np.sin(2 * np.pi * vibrato_hz * t) * 0.004) if (vibrato_hz and dur > 0.35) else 0.0
        wave = np.sin(2 * np.pi * hz * t * (1 + vib)) + 0.25 * np.sin(2 * np.pi * 2 * hz * t)
        env = np.ones(ns)
        fade = int(0.012 * sr)
        if ns > 2 * fade:
            env[:fade] = np.linspace(0, 1, fade)
            env[-fade:] = np.linspace(1, 0, fade)
        chunks.append(wave * env * 0.3)
    return np.concatenate(chunks).astype(np.float32) if chunks else np.zeros(1, np.float32)


@pytest.fixture(scope="module")
def minuet():
    path = str(SCORES / "minuet_g.musicxml")
    return path, parse_score(path), get_tempo_bpm(path)


def _enriched_report(tmp_path, minuet, cents_bias=0.0, vibrato_hz=0.0):
    path, expected, bpm = minuet
    audio = _synth_notes(expected, bpm, cents_bias=cents_bias, vibrato_hz=vibrato_hz)
    wav = str(tmp_path / "take.wav")
    sf.write(wav, audio, SR)
    exp = expected[:24]
    points, raw_points = analyze_audio_tracks(wav)
    onsets = detect_onsets(wav)
    report = build_report(exp, bpm, points, onsets, 440.0, False, chord_analyzer=ChordAnalyzer(wav))
    attach_note_metrics(report, exp, bpm, points, onsets, wav, raw_points=raw_points)
    report.analysis = build_analysis(report)
    return report


# --- pitch engine selection ---------------------------------------------------

def test_default_engine_is_fast_yin(monkeypatch):
    monkeypatch.delenv("TENTACLE_PITCH_ENGINE", raising=False)
    assert selected_engine() == "yin"
    assert active_engine() == "yin"  # the fast, instant-scoring default


def test_can_select_swiftf0(monkeypatch):
    monkeypatch.setenv("TENTACLE_PITCH_ENGINE", "swiftf0")
    assert selected_engine() == "swiftf0"
    # active resolves to swiftf0 when its package is present, else YIN.
    assert active_engine() == ("swiftf0" if _swiftf0_available() else "yin")


def test_unknown_engine_falls_back_to_yin(monkeypatch):
    monkeypatch.setenv("TENTACLE_PITCH_ENGINE", "banana")
    assert selected_engine() == "yin"


def test_dropped_engines_resolve_to_yin(monkeypatch):
    """pYIN and CREPE were dropped (too slow / undeployable); requesting either is
    treated as an unknown value and resolves to fast YIN, never errors."""
    for dropped in ("pyin", "crepe"):
        monkeypatch.setenv("TENTACLE_PITCH_ENGINE", dropped)
        assert selected_engine() == "yin"
        assert active_engine() == "yin"


def test_pitch_detection_still_works_through_delegation(minuet):
    """detect_pitch now delegates; the YIN path must still produce real pitch."""
    _, expected, bpm = minuet
    import tempfile

    audio = _synth_notes(expected, bpm)
    f = tempfile.mktemp(suffix=".wav")
    sf.write(f, audio, SR)
    try:
        points = analyze_audio(f)
        assert len(points) > 30
        assert all(0 < p.detected_hz < 5000 for p in points)
    finally:
        os.remove(f)


def test_swiftf0_self_disables_to_yin(monkeypatch):
    """Requesting SwiftF0 without the package present resolves to YIN (now the sole
    fallback, since pYIN was dropped) — never errors for the missing optional pkg."""
    from app.scoring.pitch_detectors import active_engine

    monkeypatch.delenv("TENTACLE_PITCH_ENGINE", raising=False)
    assert selected_engine("swiftf0") == "swiftf0"
    if not _swiftf0_available():
        assert active_engine("swiftf0") == "yin"


def test_auto_engine_prefers_swiftf0_then_yin(monkeypatch):
    """'auto' upgrades to SwiftF0 when available, else degrades to YIN silently."""
    from app.scoring.pitch_detectors import active_engine

    monkeypatch.delenv("TENTACLE_PITCH_ENGINE", raising=False)
    assert selected_engine("auto") == "auto"
    assert active_engine("auto") == ("swiftf0" if _swiftf0_available() else "yin")


def test_analyze_audio_swiftf0_engine_runs(minuet):
    """analyze_audio(engine='swiftf0') always yields pitch — via SwiftF0 if present,
    else the YIN fallback — never raising for the missing optional package."""
    _, expected, bpm = minuet
    import tempfile

    audio = _synth_notes(expected, bpm)
    f = tempfile.mktemp(suffix=".wav")
    sf.write(f, audio, SR)
    try:
        assert len(analyze_audio(f, engine="swiftf0")) > 30
    finally:
        os.remove(f)


def test_per_request_engine_overrides_env(monkeypatch):
    """A per-request engine (the client dropdown) wins over the env default."""
    monkeypatch.setenv("TENTACLE_PITCH_ENGINE", "yin")
    assert selected_engine("swiftf0") == "swiftf0"
    assert selected_engine("banana") == "yin"  # invalid request -> safe fallback
    # A dropped engine requested per-request also resolves to YIN.
    assert active_engine("crepe") == "yin"


def test_analyze_audio_accepts_engine_override(minuet):
    """analyze_audio threads the per-request engine through without error."""
    _, expected, bpm = minuet
    import tempfile

    audio = _synth_notes(expected, bpm)
    f = tempfile.mktemp(suffix=".wav")
    sf.write(f, audio, SR)
    try:
        assert len(analyze_audio(f, engine="yin")) > 30
    finally:
        os.remove(f)


def test_leading_silence_offset_detected(tmp_path):
    """leading_silence_ms reports where sound begins, for the playback-cursor anchor."""
    from app.scoring.audio_pipeline import leading_silence_ms

    sr = SR
    silence = np.zeros(int(0.5 * sr))  # 500 ms of nothing up front
    t = np.arange(int(0.8 * sr)) / sr
    tone = 0.6 * np.sin(2 * np.pi * 440.0 * t)
    wav = str(tmp_path / "lead.wav")
    sf.write(wav, np.concatenate([silence, tone]), sr)
    offset = leading_silence_ms(wav)
    assert 400.0 <= offset <= 600.0  # ~500 ms, give trim some slack


# --- richer report enrichment -------------------------------------------------

def test_metrics_attached_to_detected_notes(tmp_path, minuet):
    report = _enriched_report(tmp_path, minuet)
    detected = [n for n in report.notes if n.detected_hz is not None and n.pitch_name != "rest"]
    assert detected, "expected some detected notes"
    assert any(isinstance(n.metrics, NoteMetrics) for n in detected)
    # Every detected note should carry a loudness + steadiness read.
    with_metrics = [n for n in detected if n.metrics]
    assert any(n.metrics.loudness_db is not None for n in with_metrics)
    assert any(n.metrics.steadiness_cents is not None for n in with_metrics)


def test_sharp_take_reports_sharp_tendency(tmp_path, minuet):
    report = _enriched_report(tmp_path, minuet, cents_bias=14.0)
    assert report.analysis is not None
    assert report.analysis.pitch_tendency_cents is not None
    assert report.analysis.pitch_tendency_cents > 7.0
    assert any("sharp" in r.lower() for r in report.analysis.recommendations)


def test_vibrato_is_detected(tmp_path, minuet):
    report = _enriched_report(tmp_path, minuet, vibrato_hz=5.5)
    assert report.analysis is not None
    # At least one sustained note should register vibrato near the synthesized rate.
    rates = [n.metrics.vibrato_rate_hz for n in report.notes if n.metrics and n.metrics.vibrato_rate_hz]
    assert rates, "expected vibrato to be detected on sustained notes"
    assert any(4.0 <= r <= 7.5 for r in rates)


def test_vibrato_extent_measured_from_raw_contour(tmp_path, minuet):
    """Extent must be read from the pre-smoothing contour: the 150 ms grading
    median attenuates the 5-7 Hz oscillation, so measuring on the smoothed
    track under-reports vibrato width (rate largely survives; width doesn't)."""
    path, expected, bpm = minuet
    audio = _synth_notes(expected, bpm, vibrato_hz=5.5)
    wav = str(tmp_path / "vib.wav")
    sf.write(wav, audio, SR)
    exp = expected[:24]
    points, raw_points = analyze_audio_tracks(wav)
    onsets = detect_onsets(wav)

    with_raw = build_report(exp, bpm, points, onsets, 440.0, False,
                            chord_analyzer=ChordAnalyzer(wav))
    attach_note_metrics(with_raw, exp, bpm, points, onsets, wav, raw_points=raw_points)
    smoothed_only = build_report(exp, bpm, points, onsets, 440.0, False,
                                 chord_analyzer=ChordAnalyzer(wav))
    attach_note_metrics(smoothed_only, exp, bpm, points, onsets, wav)

    def extents(report):
        return [n.metrics.vibrato_extent_cents for n in report.notes
                if n.metrics and n.metrics.vibrato_extent_cents]

    raw_ext = extents(with_raw)
    assert raw_ext, "vibrato should be measurable from the raw contour"
    # The synth modulates ~±7 cents; the raw read should see most of that
    # (p95-p5 of a sine ~= 2x amplitude) while the smoothed read is attenuated.
    assert max(raw_ext) >= 10.0
    sm_ext = extents(smoothed_only)
    assert max(raw_ext) > (max(sm_ext) if sm_ext else 0.0), (
        "raw-contour extent should exceed the smoothed-contour read")


def test_analysis_always_has_a_recommendation(tmp_path, minuet):
    report = _enriched_report(tmp_path, minuet)
    assert report.analysis is not None
    assert len(report.analysis.recommendations) >= 1


# --- Phase 5: audio-to-audio comparison --------------------------------------

@pytest.fixture(scope="module")
def two_takes(tmp_path_factory, minuet):
    _, expected, bpm = minuet
    d = tmp_path_factory.mktemp("compare")
    a = _synth_notes(expected, bpm)
    b = _synth_notes(expected, bpm)
    pa, pb = str(d / "a.wav"), str(d / "b.wav")
    sf.write(pa, a, SR)
    sf.write(pb, b, SR)
    return pa, pb


def test_identical_takes_score_high(two_takes):
    pa, pb = two_takes
    report = compare_recordings(pa, pb, segments=6)
    assert report.overall_score >= 85.0
    assert 0.9 <= report.tempo_ratio <= 1.1
    assert len(report.segments) >= 1
    assert all(0.0 <= s.similarity <= 100.0 for s in report.segments)


def test_different_material_scores_lower(tmp_path, minuet):
    _, expected, bpm = minuet
    take = _synth_notes(expected, bpm)
    # Reference = pure noise: no harmonic resemblance at all.
    rng = np.random.default_rng(0)
    noise = (rng.standard_normal(len(take)) * 0.2).astype(np.float32)
    pa, pb = str(tmp_path / "take.wav"), str(tmp_path / "noise.wav")
    sf.write(pa, take, SR)
    sf.write(pb, noise, SR)
    report = compare_recordings(pa, pb, segments=4)
    matching = compare_recordings(pa, pa, segments=4)
    assert report.overall_score < matching.overall_score


def test_compare_http(two_takes):
    """The /compare endpoint accepts two uploads and returns a comparison report."""
    from fastapi.testclient import TestClient

    from app.main import app

    pa, pb = two_takes
    with TestClient(app) as client, open(pa, "rb") as fa, open(pb, "rb") as fb:
        resp = client.post(
            "/compare",
            files={"audio": ("a.wav", fa, "audio/wav"), "reference": ("b.wav", fb, "audio/wav")},
            data={"segments": "5"},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert "overall_score" in body and "segments" in body
    assert body["overall_score"] >= 85.0


def test_analyze_http_includes_analysis(minuet):
    """The /analyze endpoint now returns the richer analysis block."""
    import tempfile

    from fastapi.testclient import TestClient

    from app.main import app

    _, expected, bpm = minuet
    audio = _synth_notes(expected, bpm)
    wav = tempfile.mktemp(suffix=".wav")
    sf.write(wav, audio, SR)
    try:
        with TestClient(app) as client, open(wav, "rb") as fa:
            resp = client.post(
                "/analyze",
                files={"audio": ("take.wav", fa, "audio/wav")},
                data={"score_id": "minuet_g"},
            )
        assert resp.status_code == 200
        body = resp.json()
        assert body.get("analysis") is not None
        assert "recommendations" in body["analysis"]
        assert body["analysis"]["detector_engine"] in {"yin", "pyin", "crepe"}
        # A detected note should carry metrics.
        assert any(n.get("metrics") for n in body["notes"])
    finally:
        os.remove(wav)


def test_score_notes_from_upload(minuet):
    """POST /score/notes parses an uploaded MusicXML into a playable timeline."""
    from fastapi.testclient import TestClient

    from app.main import app

    path, _expected, _bpm = minuet
    with TestClient(app) as client, open(path, "rb") as f:
        resp = client.post(
            "/score/notes", files={"score": ("minuet_g.musicxml", f, "application/xml")}
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["tempo_bpm"] > 0
    assert any(not n["is_rest"] for n in body["notes"])
    assert "beats_per_measure" in body


def test_score_notes_rejects_garbage():
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as client:
        resp = client.post(
            "/score/notes", files={"score": ("bad.musicxml", b"<not-music/>", "application/xml")}
        )
    assert resp.status_code == 400


def test_audio_quality_flags_bad_takes(tmp_path, minuet):
    """Bad-take detection: empty, too-quiet, and clipping recordings are flagged."""
    from app.scoring import audio_quality

    _, expected, bpm = minuet
    # Empty
    empty = str(tmp_path / "empty.wav")
    sf.write(empty, np.zeros(10, np.float32), SR)
    assert audio_quality(empty)  # some warning
    # Too quiet
    quiet = str(tmp_path / "quiet.wav")
    sf.write(quiet, (_synth_notes(expected, bpm, count=8) * 0.005).astype(np.float32), SR)
    assert any("quiet" in w.lower() for w in audio_quality(quiet))
    # Clipping
    clip = str(tmp_path / "clip.wav")
    sf.write(clip, np.ones(SR, np.float32), SR)
    assert any("clip" in w.lower() for w in audio_quality(clip))
    # A clean take => no warnings.
    good = str(tmp_path / "good.wav")
    sf.write(good, _synth_notes(expected, bpm, count=12), SR)
    assert audio_quality(good) == []


def test_analyze_report_has_warnings_field(minuet):
    """A clean take's /analyze report carries an (empty) warnings list."""
    import tempfile

    from fastapi.testclient import TestClient

    from app.main import app

    _, expected, bpm = minuet
    wav = tempfile.mktemp(suffix=".wav")
    sf.write(wav, _synth_notes(expected, bpm, count=12), SR)
    try:
        with TestClient(app) as client, open(wav, "rb") as fa:
            resp = client.post(
                "/analyze",
                files={"audio": ("take.wav", fa, "audio/wav")},
                data={"score_id": "minuet_g"},
            )
        assert resp.status_code == 200
        assert isinstance(resp.json().get("warnings"), list)
    finally:
        os.remove(wav)


def test_infer_tempo_from_duration(minuet):
    """Tempo is recovered from take length vs total beats; implausible -> fallback."""
    from app.scoring import infer_tempo_bpm

    _, expected, score_bpm = minuet
    exp = expected[:8]
    total_beats = max(n.beat_start + n.duration_beats for n in exp)
    # Played at exactly the score tempo => duration matches => same bpm back.
    dur = total_beats * 60.0 / score_bpm
    assert abs(infer_tempo_bpm(exp, dur, score_bpm) - score_bpm) < 0.5
    # Played twice as slow => half the tempo.
    assert abs(infer_tempo_bpm(exp, dur * 2, score_bpm) - score_bpm / 2) < 0.5
    # Nonsense duration => fall back to the score tempo.
    assert infer_tempo_bpm(exp, 0.0, score_bpm) == score_bpm


def test_fit_tempo_from_onsets_recovers_played_tempo(minuet):
    """The onset-fit recovers the tempo the take was played at — even from a
    wrong/absent score marking — instead of the fragile duration average."""
    from app.scoring import detect_onsets, fit_tempo_from_onsets

    _, expected, score_bpm = minuet
    exp = expected[:32]
    played_bpm = score_bpm * 0.8  # play it slower than written
    audio = _synth_notes(expected, played_bpm, count=32)
    wav = __import__("tempfile").mktemp(suffix=".wav")
    sf.write(wav, audio, SR)
    try:
        onsets = detect_onsets(wav)
        # From the score marking, and from a wrong marking (within the search
        # range), it lands near the tempo actually played.
        fit_a = fit_tempo_from_onsets(exp, onsets, score_bpm)
        fit_b = fit_tempo_from_onsets(exp, onsets, score_bpm * 1.4)
        assert abs(fit_a - played_bpm) < 0.1 * played_bpm
        assert abs(fit_b - played_bpm) < 0.15 * played_bpm
    finally:
        os.remove(wav)


def test_analyze_accepts_auto_tempo(minuet):
    """/analyze accepts auto_tempo and still returns a graded report."""
    import tempfile

    from fastapi.testclient import TestClient

    from app.main import app

    _, expected, bpm = minuet
    audio = _synth_notes(expected, bpm, count=12)
    wav = tempfile.mktemp(suffix=".wav")
    sf.write(wav, audio, SR)
    try:
        with TestClient(app) as client, open(wav, "rb") as fa, open(
            str(SCORES / "minuet_g.musicxml"), "rb"
        ) as fs:
            resp = client.post(
                "/analyze",
                files={
                    "audio": ("take.wav", fa, "audio/wav"),
                    "score": ("minuet_g.musicxml", fs, "application/xml"),
                },
                data={"auto_tempo": "true"},
            )
        assert resp.status_code == 200
        assert "overall_score" in resp.json()
    finally:
        os.remove(wav)


def test_expressive_leading_tone(minuet):
    """Leading tones are detected, and expressive grading forgives their sharpness
    (but never flatness)."""
    from app.scoring import parse_score
    from app.scoring.scoring import grade_cents

    path, _e, _b = minuet
    annotated = parse_score(path, annotate_expressive=True)
    lts = [n for n in annotated if n.expressive_role]
    assert lts, "expected leading tones to be flagged"
    lt = lts[0]
    # +40¢ sharp on a leading tone: past the 35¢ yellow band strict, but the
    # expressive allowance (≥12¢ leading-tone bonus) pulls it back to acceptable.
    assert grade_cents(40, lt.target_hz, False, lt.expressive_bonus) == "red"
    assert grade_cents(40, lt.target_hz, True, lt.expressive_bonus) in {"green", "yellow"}
    # Flatness is never forgiven.
    assert grade_cents(-40, lt.target_hz, True, lt.expressive_bonus) == "red"


def test_analyze_expressive_flag_annotates(minuet):
    """/analyze with expressive=true returns expressive_role on forgiven notes."""
    import tempfile

    from fastapi.testclient import TestClient

    from app.main import app

    _, expected, bpm = minuet
    # Render the take ~20¢ sharp so leading tones land in the forgiven band.
    wav = tempfile.mktemp(suffix=".wav")
    sf.write(wav, _synth_notes(expected, bpm, cents_bias=20.0, count=40), SR)
    try:
        with TestClient(app) as client, open(wav, "rb") as fa, open(
            str(SCORES / "minuet_g.musicxml"), "rb"
        ) as fs:
            resp = client.post(
                "/analyze",
                files={"audio": ("t.wav", fa, "audio/wav"), "score": ("m.musicxml", fs, "application/xml")},
                data={"expressive": "true"},
            )
        assert resp.status_code == 200
        # The expressive field is present on note results (string, possibly empty).
        assert all("expressive_role" in n for n in resp.json()["notes"])
    finally:
        os.remove(wav)


def test_note_results_carry_beat_position(tmp_path, minuet):
    """NoteResults mirror ExpectedNote.beat_start/duration_beats so the client can
    place each graded result on the rendered notation (annotated sheet view)."""
    _, expected, bpm = minuet
    exp = expected[:12]
    wav = str(tmp_path / "beats.wav")
    sf.write(wav, _synth_notes(expected, bpm, count=12), SR)
    points = analyze_audio(wav)
    onsets = detect_onsets(wav)
    report = build_report(exp, bpm, points, onsets, 440.0, False, chord_analyzer=ChordAnalyzer(wav))
    assert [r.beat_start for r in report.notes] == [n.beat_start for n in exp]
    assert [r.duration_beats for r in report.notes] == [n.duration_beats for n in exp]


def test_weakest_measures_pinpoint_the_sour_bar(tmp_path, minuet):
    """One deliberately detuned bar surfaces (worst-first) in
    analysis.weakest_measures, carrying the beat bounds the client slices the
    play-along timeline with for a one-tap practice drill."""
    import dataclasses

    _, expected, bpm = minuet
    exp = expected[:24]
    assert all(n.measure is not None for n in exp), "parse_score must number measures"
    sour = next(n.measure for n in exp if not n.is_rest and n.measure >= 2)
    # Render that one bar 45¢ flat; everything else in tune.
    detuned = [
        dataclasses.replace(n, target_hz=n.target_hz * 2 ** (-45.0 / 1200.0))
        if (n.measure == sour and not n.is_rest)
        else n
        for n in exp
    ]
    wav = str(tmp_path / "sour.wav")
    sf.write(wav, _synth_notes(detuned, bpm, count=24), SR)
    points = analyze_audio(wav)
    onsets = detect_onsets(wav)
    report = build_report(exp, bpm, points, onsets, 440.0, False, chord_analyzer=ChordAnalyzer(wav))
    # NoteResults mirror the score's measure numbers.
    assert [r.measure for r in report.notes] == [n.measure for n in exp]
    analysis = build_analysis(report)
    assert analysis.weakest_measures, "the sour bar should be flagged"
    worst = analysis.weakest_measures[0]
    assert worst["measure"] == sour
    assert worst["score"] < 60.0
    # Beat bounds match the bar's played notes (what the drill slices on).
    in_bar = [n for n in exp if n.measure == sour]
    assert worst["beat_start"] == pytest.approx(min(n.beat_start for n in in_bar), abs=1e-3)
    assert worst["beat_end"] == pytest.approx(
        max(n.beat_start + n.duration_beats for n in in_bar), abs=1e-3
    )


def test_compare_report_serializes():
    """ComparisonReport.to_json round-trips (used by the /compare endpoint)."""
    from app.compare import ComparisonReport, SegmentScore

    rep = ComparisonReport(
        overall_score=90.0,
        duration_user_s=10.0,
        duration_ref_s=10.0,
        tempo_ratio=1.0,
        mean_timing_offset_s=0.0,
        segments=[SegmentScore(0, 0.0, 5.0, 90.0, 0.0, "green")],
        recommendations=["nice"],
    )
    import json

    parsed = json.loads(rep.to_json())
    assert parsed["overall_score"] == 90.0
    assert parsed["segments"][0]["grade"] == "green"
