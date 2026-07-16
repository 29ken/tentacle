"""Piece-difficulty adjustment in the skill estimator (baseline.py).

Fixes the audit's #1 defect: a flawless easy piece and a flawless hard piece used to
move a skill estimate identically. Now a graded take's value is shifted by the piece's
difficulty (bounded), so difficulty finally reaches the estimate.
"""
import pytest

from app.student import baseline as D
from app.student.baseline import extract_observations
from app.student.model import AnalysisRecord, PracticeSession, now_iso


def _report(cents: float = 4.0, n: int = 8) -> dict:
    """A minimal /analyze-shaped payload: n correctly-played single notes at `cents`
    off — yields one graded-take intonation observation (100*(1 - mean|cents|/60))."""
    return {
        "notes": [
            {"index": i, "pitch_name": "A4", "target_hz": 440.0, "detected_hz": 441.0,
             "cents_off": cents, "grade": "green", "timing_ms_off": 10.0, "chord_notes": []}
            for i in range(n)
        ]
    }


def _session(difficulty=None) -> PracticeSession:
    piece = {"title": "X"}
    if difficulty is not None:
        piece["difficulty"] = difficulty
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso(), piece=piece)
    ses.analyses = [AnalysisRecord(id="a", kind="performance_report",
                                   created_at=now_iso(), payload=_report())]
    return ses


def test_difficulty_adjust_is_a_bounded_nudge_around_par():
    assert D._difficulty_adjust(80.0, D.DIFF_REF) == 80.0            # par -> unchanged
    assert D._difficulty_adjust(80.0, 100.0) == pytest.approx(80 + D.DIFF_BONUS / 2)
    assert D._difficulty_adjust(80.0, 0.0) == pytest.approx(80 - D.DIFF_BONUS / 2)
    assert D._difficulty_adjust(95.0, 100.0) == 100.0               # clamps at 100
    assert D._difficulty_adjust(5.0, 0.0) == 0.0                    # clamps at 0


def test_piece_difficulty_read_and_validation():
    assert D._piece_difficulty(_session(90)) == 90.0
    assert D._piece_difficulty(_session(None)) is None              # absent -> no adjust
    assert D._piece_difficulty(_session(150)) is None               # out of range ignored
    assert D._piece_difficulty(_session(True)) is None              # bool is not a difficulty


def test_hard_piece_beats_easy_piece_for_the_same_take():
    base = extract_observations(_session(None))["intonation"][0]     # ~93.3, unadjusted
    hard = extract_observations(_session(90))["intonation"][0]       # shifted up
    easy = extract_observations(_session(10))["intonation"][0]       # shifted down
    assert easy < base < hard                                       # the whole point
    # Provenance is preserved; only graded takes are adjusted.
    assert extract_observations(_session(90))["intonation"][2] == "graded_take"


def test_no_difficulty_is_a_no_op_backward_compatible():
    # A take with no piece difficulty (scales, generated exercises, old clients)
    # grades exactly as before.
    assert extract_observations(_session(None))["intonation"][0] == pytest.approx(
        100.0 * (1.0 - 4.0 / 60.0), abs=0.1
    )
