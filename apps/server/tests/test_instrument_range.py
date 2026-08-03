"""Instrument-aware pitch detection: cello/bass low strings become trackable,
violin/viola stay byte-identical (zero regression).

The default YIN config floors at ~98 Hz (G2), which is tuned for the violin's fast
notes but cuts off the cello's low C (C2 = 65 Hz) and nearly all of the double bass
(E1 = 41 Hz). ``detect_f0(..., instrument=...)`` swaps in a lower fmin + longer frame
for cello/bass ONLY — violin/viola (and None/unknown) keep the historical config.
"""
from __future__ import annotations

import numpy as np
import pytest

from app.scoring.pitch_detectors import (
    detect_f0, active_floor, YIN_FMIN_HZ, YIN_FRAME, _YIN_INSTRUMENT_CONFIG,
)
from tests.synth import synth, Note, note_hz

SR = 44100
HOP = int(SR * 0.010)


def _track(note: str, instrument: str | None):
    """Median cents-error and voiced-recall for a sustained clean tone."""
    hz = note_hz(note)
    b = synth([Note(hz=hz, dur_s=0.7)], sr=SR, seed=1)
    freqs, confs = detect_f0(b.y, b.sr, HOP, engine="yin", instrument=instrument)
    floor = active_floor("yin")
    n = min(len(freqs), len(b.truth_hz))
    freqs, confs, voiced = freqs[:n], confs[:n], b.voiced[:n]
    # steady-state frames only (skip attack/release edges)
    idx = np.where(voiced)[0]
    core = np.zeros(n, dtype=bool)
    core[idx[3:-3]] = True
    det = (confs >= floor) & (freqs > 0) & core
    recall = float(det.sum()) / max(int(core.sum()), 1)
    if det.sum() == 0:
        return float("nan"), recall
    cents = 1200.0 * np.log2(freqs[det] / hz)
    return float(np.median(np.abs(cents))), recall


def test_config_map_only_low_instruments():
    """Only cello/bass override the default; violin/viola/None keep it."""
    assert set(_YIN_INSTRUMENT_CONFIG) == {"cello", "bass"}
    # Defaults are the historical constants (what the shipped violin path uses).
    assert _YIN_INSTRUMENT_CONFIG.get("violin", (YIN_FMIN_HZ, YIN_FRAME)) == (YIN_FMIN_HZ, YIN_FRAME)


@pytest.mark.parametrize("instrument", [None, "violin", "viola", "VIOLIN", "unknown-instrument", ""])
def test_default_path_byte_identical(instrument):
    """Any non-cello/bass instrument yields EXACTLY the violin-default detection —
    a hard regression guard: existing grades cannot shift."""
    hz = note_hz("A4")
    b = synth([Note(hz=hz, dur_s=0.6)], sr=SR, seed=2)
    base_f, base_c = detect_f0(b.y, b.sr, HOP, engine="yin", instrument=None)
    got_f, got_c = detect_f0(b.y, b.sr, HOP, engine="yin", instrument=instrument)
    assert np.array_equal(base_f, got_f)
    assert np.array_equal(base_c, got_c)


def test_viola_low_string_already_covered():
    """Viola's low C3 (131 Hz) is above the default floor — no special config needed."""
    med, recall = _track("C3", "viola")
    assert recall >= 0.9 and med <= 20


@pytest.mark.parametrize("note", ["C2", "G2", "D3", "A3", "A4"])
def test_cello_range_tracked(note):
    """The whole cello range — including the low C string (C2 = 65 Hz) — tracks
    with the cello config."""
    med, recall = _track(note, "cello")
    assert recall >= 0.9, f"cello {note}: recall {recall:.2f}"
    assert med <= 25, f"cello {note}: |cents| {med:.1f}"


@pytest.mark.parametrize("note", ["E1", "A1", "D2", "G2", "G3"])
def test_bass_range_tracked(note):
    """The whole double-bass range — including the low E1 (41 Hz) — tracks with
    the bass config."""
    med, recall = _track(note, "bass")
    assert recall >= 0.9, f"bass {note}: recall {recall:.2f}"
    assert med <= 25, f"bass {note}: |cents| {med:.1f}"


@pytest.mark.parametrize("note,instrument", [("C2", "cello"), ("E1", "bass")])
def test_low_string_needs_the_config(note, instrument):
    """The low strings are UNtracked on the default (violin) config — this is what
    the instrument-aware config fixes (not a no-op)."""
    _, recall_default = _track(note, None)          # violin default floor ~98 Hz
    _, recall_instr = _track(note, instrument)      # instrument-specific low config
    assert recall_default < 0.5, f"{note} unexpectedly tracked on default: {recall_default:.2f}"
    assert recall_instr >= 0.9, f"{note} not tracked on {instrument}: {recall_instr:.2f}"
