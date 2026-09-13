"""Regression thresholds for the SHIPPED pitch engines (frame-level ground truth).

The synthetic bench (``tests/synth.py``) knows the exact f0 at every frame, so this
locks in the accuracy/speed the engines were tuned to — a future change that slows
a detector down or loosens its tracking (e.g. re-introducing the long YIN frame, or
breaking the SwiftF0 hop resampling) fails here instead of silently degrading every
grade. Thresholds sit a margin below the measured numbers so they catch real
regressions without being flaky.

Measured at tuning time (see scripts/eval_pitch_bench.py):
    yin     RPA50 99.3  RPA10 97.4  oct 0.1%  Vrec 99.9  med 1.5¢   (periodicity voicing)
    swiftf0 RPA50 93.4  RPA10 70.4  oct 0.4%  Vrec 95.2  med 6.8¢

The YIN voicing gate is frame PERIODICITY, not loudness — that lifted the soft-note
`dynamics` condition from 82% to ~99% (a pp note under a loud peak no longer falls
below the floor); see app/scoring/pitch_detectors._detect_yin.

Only yin + swiftf0 ship; the dropped baselines (pyin, crepe) are graded separately
by scripts/eval_pitch_bench.py --include-dropped, not here.
"""

from __future__ import annotations

import statistics

import pytest

from app.scoring.pitch_detectors import _swiftf0_available
from tests.bench_eval import evaluate, run_engine
from tests.synth import all_benches, double_stop_cases


def _aggregate(engine: str) -> dict:
    """Mean metrics + ms/s for one engine across the whole synthetic bench."""
    benches = all_benches()
    rows, total_ms, total_s = [], 0.0, 0.0
    for b in benches:
        freqs, confs, floor, ms = run_engine(b.y, b.sr, engine)
        rows.append(evaluate(b.truth_hz, b.voiced, freqs, confs, floor))
        total_ms += ms
        total_s += len(b.y) / b.sr

    def mean(key):
        vals = [r[key] for r in rows if r[key] == r[key]]  # drop NaN
        return statistics.mean(vals) if vals else float("nan")

    return {
        "rpa50": mean("rpa50"), "rpa25": mean("rpa25"), "rpa10": mean("rpa10"),
        "med_cents": mean("med_cents"), "octave_rate": mean("octave_rate"),
        "v_recall": mean("v_recall"), "v_fa": mean("v_fa"),
        "ms_per_s": total_ms / total_s,
        "per_cond": {b.name: r for b, r in zip(benches, rows)},
    }


# --- YIN: the fast default --------------------------------------------------

def test_yin_overall_accuracy():
    m = _aggregate("yin")
    assert m["rpa50"] >= 0.95, f"YIN RPA50 regressed: {m['rpa50']:.3f}"
    assert m["rpa10"] >= 0.90, f"YIN RPA10 regressed: {m['rpa10']:.3f}"
    assert m["octave_rate"] <= 0.02, f"YIN octave errors up: {m['octave_rate']:.3f}"
    assert m["med_cents"] <= 3.0, f"YIN median cents loosened: {m['med_cents']:.2f}"
    assert m["v_recall"] >= 0.95, f"YIN voicing recall dropped: {m['v_recall']:.3f}"


def test_yin_handles_the_hard_conditions():
    """The short-frame tune specifically fixed fast notes and heavy noise (both
    were ~70-78% RPA50 with the old 2048-sample frame); the periodicity voicing gate
    then fixed soft notes (`dynamics` was 82% under the old loudness floor)."""
    cond = _aggregate("yin")["per_cond"]
    assert cond["very_fast_60ms"]["rpa50"] >= 0.85
    assert cond["noise_snr5"]["rpa50"] >= 0.85
    assert cond["weak_fundamental"]["rpa50"] >= 0.90
    # Soft pp notes must survive a loud peak — guards the periodicity voicing gate
    # against a regression back to loudness-relative gating.
    assert cond["dynamics"]["rpa50"] >= 0.95


def test_yin_is_fast():
    # Guards against re-introducing a slow configuration (pYIN was ~2000 ms/s).
    assert _aggregate("yin")["ms_per_s"] < 200.0


# --- SwiftF0: the neural cross-check (optional package) ---------------------

@pytest.mark.skipif(not _swiftf0_available(), reason="swift_f0 not installed")
def test_swiftf0_overall_accuracy():
    m = _aggregate("swiftf0")
    assert m["rpa50"] >= 0.88, f"SwiftF0 RPA50 regressed: {m['rpa50']:.3f}"
    assert m["octave_rate"] <= 0.03, f"SwiftF0 octave errors up: {m['octave_rate']:.3f}"
    assert m["v_recall"] >= 0.90, f"SwiftF0 voicing recall dropped: {m['v_recall']:.3f}"
    assert m["ms_per_s"] < 200.0


# --- Polyphony: score-informed double-stop / chord measurement -------------

def test_double_stops_measured_accurately():
    """ChordAnalyzer reads every expected pitch of a double stop / rolled chord
    straight from the spectrum, independent of the f0 engine. On clean synthetic
    chords every detected stop should land within a few cents.

    A voice may legitimately come back MASKED (a MaskedVoice, not a number) when every
    one of its partials coincides with the lower stop's harmonics, so a single mic
    cannot tell an in-tune coincident voice from a missing one. ChordAnalyzer used to
    abstain (None) there; it now hands back the coincident partial, flagged, and the
    grader treats the pair as one event (see audio_pipeline._measure_hidden). In this
    idealised additive-sine bench that happens for the perfect octave and the unison;
    on real violin tone (inharmonicity, vibrato, independent bowing) those voices are
    usually observable. So a mask is allowed ONLY for the fully-coincident intervals —
    and even then its reading must be accurate — every other stop must be detected
    outright, and a plain None (looked, found nothing) is a miss anywhere."""
    import math
    import os
    import tempfile

    import soundfile as sf

    from app.scoring.audio_pipeline import ChordAnalyzer, clear_decoded_audio_cache
    from app.scoring.contract import MaskedVoice

    # Intervals whose upper voice has no unshared partial in pure additive synth.
    MAY_MASK = {"octave", "unison_ish"}
    worst = 0.0
    for case in double_stop_cases():
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            sf.write(f.name, case["y"], case["sr"])
            path = f.name
        try:
            clear_decoded_audio_cache()
            got = ChordAnalyzer(path).measure(case["start_ms"], case["end_ms"], case["true_hzs"])
            for true_hz, det in zip(case["true_hzs"], got):
                assert det is not None, f"{case['name']}: missed a stop ({true_hz:.0f} Hz)"
                if isinstance(det, MaskedVoice):
                    assert case["name"] in MAY_MASK, \
                        f"{case['name']}: masked a stop that has partials of its own ({true_hz:.0f} Hz)"
                    det = det.shared_hz  # the reading the grader will use — must be right too
                worst = max(worst, abs(1200.0 * math.log2(det / true_hz)))
        finally:
            os.unlink(path)
    assert worst <= 20.0, f"double-stop intonation error too large: {worst:.1f}¢"


def test_an_unplayed_upper_voice_is_not_masked_when_the_shared_partial_is_silent():
    """MaskedVoice means the energy IS there at the coincident partial and one mic
    cannot say whose it is (contract.py). When the lower stop's coincident harmonic is
    itself under the presence floor there is no energy at the only place the upper
    voice could hide, so it was not played — and it must come back None (missing),
    not as an in-tune mask. The activation gate upstream does not catch this case: it
    sums the lower voice's other even partials, any one of which clears it."""
    import os
    import tempfile

    import numpy as np
    import soundfile as sf

    from app.scoring.audio_pipeline import ChordAnalyzer, clear_decoded_audio_cache
    from app.scoring.contract import MaskedVoice
    from tests.synth import note_hz

    sr = 44100
    g3, g4 = note_hz("G3"), note_hz("G4")
    t = np.arange(int(1.2 * sr)) / sr
    # G3 alone, with its 2nd partial — the one G4 would hide under — silenced while the
    # 4th, 6th and 8th stay strong (a clarinet-ish tone; the activation bands at G4's
    # harmonics all still light up). Nothing is played at G4.
    gains = 1.0 / np.arange(1, 13)
    gains[1] = 0.0
    y = sum(g * np.sin(2 * np.pi * (i + 1) * g3 * t) for i, g in enumerate(gains))
    rng = np.random.default_rng(3)
    y = y + 0.002 * rng.standard_normal(len(t))
    y = (y / np.max(np.abs(y)) * 0.5).astype(np.float32)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        sf.write(f.name, y, sr)
        path = f.name
    try:
        clear_decoded_audio_cache()
        lower, upper = ChordAnalyzer(path).measure(0.0, 1000.0 * len(y) / sr, [g3, g4])
    finally:
        os.unlink(path)
    assert lower is not None and not isinstance(lower, MaskedVoice)
    assert not isinstance(upper, MaskedVoice), "an unplayed octave graded as an in-tune mask"
    assert upper is None
