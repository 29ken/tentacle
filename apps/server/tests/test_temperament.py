"""Temperament-aware double-stop grading (scoring.score_chord).

The interval between the two stops is graded against the JUST size (independent of
absolute pitch); the pair's DRIFT from concert pitch is graded separately, looser.
Uses the ADVANCED band (6/18c) — the level where grading a beatless just third
against the ET piano grid actually red-flags correct playing (the audit defect).
"""
import math

import pytest

from app.scoring.contract import ExpectedNote
from app.scoring.scoring import _just_interval_cents, score_chord

ADVANCED = (6.0, 18.0)
D4 = 293.66
FS4_ET = D4 * 2 ** (4 / 12)                              # ET major third above D4
FS4_JUST = D4 * 2 ** (_just_interval_cents(4) / 1200)    # just major third (386.31c, −13.7 of ET)
WINDOW = (0.0, 1000.0, 0.0)


class FakeAnalyzer:
    """Returns preset detected Hz for the chord voices."""
    def __init__(self, detected):
        self.detected = detected
    def measure(self, s, e, targets):
        return list(self.detected)
    def identify(self, s, e, expected_hz, avoid):
        return None


def _chord():
    return ExpectedNote(index=0, pitch_name="D4", target_hz=D4, beat_start=0.0,
                        duration_beats=1.0, chord_names=["D4", "F#4"], chord_hzs=[D4, FS4_ET])


def _grade(detected, just=True):
    return score_chord(_chord(), WINDOW, FakeAnalyzer(detected), 440.0, False, ADVANCED, just).grade


def _cents(a, b):  # signed cents a vs b
    return 1200.0 * math.log2(a / b)


def test_offset_table_signs_are_right():
    # The load-bearing pedagogy: major 3rd/6th NARROW (flat), minor 3rd/6th WIDE.
    assert _just_interval_cents(4) == pytest.approx(386.31, abs=0.1)   # M3 narrow
    assert _just_interval_cents(3) == pytest.approx(315.64, abs=0.1)   # m3 wide
    assert _just_interval_cents(7) == pytest.approx(701.96, abs=0.1)   # P5 ~pure
    assert _just_interval_cents(16) == pytest.approx(1586.31, abs=0.1) # compound: just 10th


def test_beatless_just_third_is_green_only_with_just_on():
    on = _grade([D4, FS4_JUST], just=True)
    off = _grade([D4, FS4_JUST], just=False)
    assert on == "green"                       # a pure third is in tune...
    assert off in ("yellow", "red")            # ...but ET grading marks it flat — the defect


def test_et_wide_third_in_a_double_stop_is_flagged_with_just_on():
    # An ET third beats against the bottom — a real fault a teacher hears.
    assert _grade([D4, FS4_ET], just=True) in ("yellow", "red")
    assert _grade([D4, FS4_ET], just=False) == "green"   # ET grading wrongly accepts it


def test_pure_interval_survives_small_drift():
    # Both notes shifted +10c together, interval kept just → interval clean, drift
    # within the looser anchor band (advanced drift green = 2x6 = 12c).
    shift = 2 ** (10 / 1200)
    assert _grade([D4 * shift, FS4_JUST * shift], just=True) == "green"


def test_pure_interval_still_penalised_by_large_drift():
    shift = 2 ** (30 / 1200)                    # 30c > drift green (12c)
    assert _grade([D4 * shift, FS4_JUST * shift], just=True) in ("yellow", "red")


def test_reported_cents_are_interval_and_drift_not_absolute():
    # Pure third drifted +10c: bottom voice reports ~+10 (drift), top reports ~0 (interval).
    shift = 2 ** (10 / 1200)
    r = score_chord(_chord(), WINDOW, FakeAnalyzer([D4 * shift, FS4_JUST * shift]),
                    440.0, False, ADVANCED, True)
    assert r.chord_notes[0].cents_off == pytest.approx(10, abs=1.5)   # drift
    assert r.chord_notes[1].cents_off == pytest.approx(0, abs=1.5)    # interval clean
