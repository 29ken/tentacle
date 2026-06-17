"""Regression thresholds for the RHYTHM detectors (onsets + tempo fit).

Ground truth comes from the synthesiser (``tests/rhythm_bench.py``): note onsets
are known exactly, and tempo pieces are rendered at a known bpm. This locks in the
energy-gated onset detector and the onset-fit tempo estimator so a regression (e.g.
removing the attack-energy gate, which let vibrato/noise spawn spurious onsets that
captured the tempo) fails here.

Measured at tuning time:
    onsets   precision 1.00  recall 1.00  F1 0.98   (was P 0.75 before the gate)
    tempo    mean err 0.8%   max 1.2%               (vibrato was 28% before)
"""

from __future__ import annotations

import os
import tempfile

import numpy as np
import pytest
import soundfile as sf

from app.scoring.audio_pipeline import clear_decoded_audio_cache, detect_onsets
from app.scoring.contract import ExpectedNote
from app.scoring.scoring import fit_tempo_from_onsets
from tests.rhythm_bench import (
    eval_onsets,
    tempo_pieces,
    trim_offset_ms,
    true_onsets_ms,
)
from tests.synth import all_benches


def _write(y: np.ndarray, sr: int) -> str:
    f = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    sf.write(f.name, y, sr)
    return f.name


def _onset_metrics() -> dict:
    """detect_onsets vs ground truth across the whole bench, per condition + mean."""
    per_cond, ps, rs, fs = {}, [], [], []
    for b in all_benches():
        path = _write(b.y, b.sr)
        try:
            clear_decoded_audio_cache()
            det = detect_onsets(path)
        finally:
            os.unlink(path)
        off = trim_offset_ms(b)
        truth = [t - off for t in true_onsets_ms(b)]
        m = eval_onsets(truth, det)
        per_cond[b.name] = m
        ps.append(m["precision"])
        rs.append(m["recall"])
        fs.append(m["f1"])
    return {"precision": float(np.mean(ps)), "recall": float(np.mean(rs)),
            "f1": float(np.mean(fs)), "per_cond": per_cond}


def test_onset_detection_precision_and_recall():
    m = _onset_metrics()
    assert m["recall"] >= 0.95, f"onset recall regressed: {m['recall']:.3f}"
    assert m["precision"] >= 0.90, f"onset precision regressed: {m['precision']:.3f}"
    assert m["f1"] >= 0.92, f"onset F1 regressed: {m['f1']:.3f}"


def test_onset_gate_kills_spurious_on_vibrato_and_noise():
    """The attack-energy gate is what fixes the false onsets that vibrato / noise /
    glissando used to produce (precision 0.20-0.50 before)."""
    cond = _onset_metrics()["per_cond"]
    assert cond["vibrato"]["precision"] >= 0.85
    assert cond["noise_snr10"]["precision"] >= 0.80
    # Glissando is a continuous slide with only 2 real onsets (start + turn), so a
    # single borderline extra drops precision to 0.67 — still 2.5x the 0.25 baseline.
    assert cond["glissando"]["precision"] >= 0.60


def test_tempo_fit_recovers_true_tempo():
    errs = {}
    for tp in tempo_pieces():
        path = _write(tp.bench.y, tp.bench.sr)
        try:
            clear_decoded_audio_cache()
            onsets = detect_onsets(path)
        finally:
            os.unlink(path)
        exp = [
            ExpectedNote(index=i, pitch_name="x", target_hz=0.0,
                         beat_start=bs, duration_beats=d, is_rest=r)
            for i, (bs, d, r) in enumerate(zip(tp.beats, tp.durs, tp.rests))
        ]
        fit = fit_tempo_from_onsets(exp, onsets, tp.score_bpm)
        errs[tp.name] = abs(fit - tp.true_bpm) / tp.true_bpm * 100.0

    assert max(errs.values()) < 5.0, f"a tempo fit is off: {errs}"
    assert np.mean(list(errs.values())) < 3.0, f"mean tempo error regressed: {errs}"
    # The vibrato piece specifically used to mis-fit by ~28% (periodic false onsets).
    assert errs["vibrato_76"] < 5.0, f"vibrato tempo regressed: {errs['vibrato_76']:.1f}%"
