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


# --- Server-side resolution at fold time (service.resolve_piece_difficulty) ----
#
# No client flow sends piece.difficulty, so the adjustment above only fires if
# the SERVICE resolves it from the library's algorithmic grade (score_difficulty
# sidecar, keyed by the catalog uid the client already sends as piece.key).


def _keyed_session(key="musetrainer:123", client_difficulty=None) -> PracticeSession:
    piece = {"key": key, "title": "X"}
    if client_difficulty is not None:
        piece["difficulty"] = client_difficulty
    return PracticeSession(id="s", user_id=1, started_at=now_iso(), piece=piece)


def test_resolver_fills_difficulty_and_leaves_the_stored_session_alone(monkeypatch):
    from app.student import service

    monkeypatch.setattr(service, "_library_difficulty",
                        lambda uid: 80.0 if uid == "musetrainer:123" else None)
    ses = _keyed_session()
    out = service.resolve_piece_difficulty(ses)
    assert out.piece["difficulty"] == 80.0
    assert "difficulty" not in ses.piece      # raw session untouched (event log)
    # Unknown uid -> the very same session object, no copy.
    other = _keyed_session(key="nope:1")
    assert service.resolve_piece_difficulty(other) is other


def test_resolver_prefers_the_library_grade_over_a_client_value(monkeypatch):
    from app.student import service

    monkeypatch.setattr(service, "_library_difficulty", lambda uid: 80.0)
    out = service.resolve_piece_difficulty(_keyed_session(client_difficulty=15.0))
    assert out.piece["difficulty"] == 80.0    # recalibratable server grade wins


def test_resolver_keeps_client_value_when_library_has_no_grade(monkeypatch):
    from app.student import service

    monkeypatch.setattr(service, "_library_difficulty", lambda uid: None)
    ses = _keyed_session(client_difficulty=15.0)
    assert service.resolve_piece_difficulty(ses) is ses
    assert ses.piece["difficulty"] == 15.0


def test_library_lookup_reads_the_sidecar_table(tmp_path, monkeypatch):
    """_library_difficulty against a real sqlite sidecar: known uid resolves,
    unknown uid and a missing db are honest Nones (never an exception)."""
    from app.library import difficulty as lib_difficulty
    from app.student import service

    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    import sqlite3

    conn = sqlite3.connect(str(db))
    conn.row_factory = sqlite3.Row
    lib_difficulty.store(conn, "test:abc", lib_difficulty.DifficultyResult(
        difficulty=77, grade=6, tier="Intermediate", sub_level="Late",
        label="Late Intermediate"))
    conn.close()
    assert service._library_difficulty("test:abc") == 77.0
    assert service._library_difficulty("test:missing") is None
    assert service._library_difficulty("") is None
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(tmp_path / "absent.db"))
    assert service._library_difficulty("test:abc") is None
