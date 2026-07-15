"""Difficulty scorer + banding (app.library.difficulty)."""
import sqlite3
from pathlib import Path

import pytest

from app.library import difficulty as D

_SERVER = Path(__file__).resolve().parent.parent
SCORES = _SERVER / "scores"
SHEETS = _SERVER / "recording_protocol" / "sheets"


def _score(path: Path) -> D.DifficultyResult:
    assert path.exists(), f"missing sample score: {path}"
    r = D.analyze_musicxml(str(path))
    assert r is not None, f"no result for {path}"
    return r


# --- banding: pure functions (the calibratable layer) -------------------------


def test_grade_of_monotonic_and_bounded():
    assert D.grade_of(0) == 1
    assert D.grade_of(100) == 10
    grades = [D.grade_of(d) for d in range(0, 101, 5)]
    assert grades == sorted(grades)            # never decreases with difficulty
    assert min(grades) >= 1 and max(grades) <= 10


def test_band_and_label_mapping():
    assert D.band_of(1) == ("Beginner", "Early")
    assert D.band_of(5) == ("Intermediate", "Mid")
    assert D.band_of(9) == ("Advanced", "Late")
    assert D.band_of(10) == ("Professional", "")
    assert D.label_of("Intermediate", "Late") == "Late Intermediate"
    assert D.label_of("Professional", "") == "Professional"
    # 3 tiers x 3 sub-levels + a Professional cap = 10 distinct grades.
    labels = {D.label_of(*D.band_of(g)) for g in range(1, 11)}
    assert len(labels) == 10


def test_boundaries_span_all_ten_grades():
    # Every grade 1..10 is reachable across the 0-100 range (no dead bands).
    reached = {D.grade_of(d) for d in range(0, 101)}
    assert reached == set(range(1, 11))


# --- real scores: ordering + per-skill sub-scores -----------------------------


def test_easy_ranks_below_hard_on_real_scores():
    twinkle = _score(SCORES / "twinkle.musicxml")
    scale = _score(SCORES / "scale.musicxml")
    highreg = _score(SHEETS / "val_highreg.musicxml")
    assert twinkle.difficulty < scale.difficulty < highreg.difficulty
    assert twinkle.tier == "Beginner"                      # Twinkle is a beginner piece
    # Every result is well-formed.
    for r in (twinkle, scale, highreg):
        assert 0 <= r.difficulty <= 100
        assert 1 <= r.grade <= 10
        assert r.tier in {"Beginner", "Intermediate", "Advanced", "Professional"}
        assert r.label
        assert set(r.subscores) == {"left_hand", "speed", "double_stops",
                                    "rhythm", "ornaments", "endurance"}


def test_double_stops_flag_the_double_stop_dimension():
    ds = _score(SCORES / "double_stops.musicxml")
    # The polyphony dimension dominates for a double-stop piece — the whole point of
    # keeping per-skill sub-scores (a piece hard for one skill, easy for another).
    assert ds.subscores["double_stops"] > 50
    assert ds.subscores["double_stops"] > ds.subscores["left_hand"]


def test_high_register_flags_the_left_hand_dimension():
    hr = _score(SHEETS / "val_highreg.musicxml")
    assert hr.subscores["left_hand"] > 50          # shifting / high positions
    assert hr.features["pmax"] > D._POS1_TOP        # actually reaches high register


# --- robustness: must never raise into an ingest/import -----------------------


def test_garbage_input_returns_none_not_raises():
    assert D.analyze_musicxml("this is not musicxml") is None
    assert D.analyze_musicxml(b"") is None
    assert D.analyze(None) is None


# --- sidecar storage ----------------------------------------------------------


def test_sidecar_store_get_roundtrip_and_upsert():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    r = _score(SCORES / "twinkle.musicxml")
    D.store(conn, "user:abc", r)

    got = D.get(conn, "user:abc")
    assert got is not None
    assert got["difficulty"] == r.difficulty and got["grade"] == r.grade
    assert got["tier"] == r.tier and got["label"] == r.label
    assert isinstance(got["subscores"], dict) and got["subscores"] == r.subscores

    # Batch lookup + a missing uid.
    many = D.get_many(conn, ["user:abc", "user:nope"])
    assert set(many) == {"user:abc"}

    # Upsert: re-storing a different result overwrites in place (no duplicate row).
    harder = _score(SHEETS / "val_highreg.musicxml")
    D.store(conn, "user:abc", harder)
    assert D.get(conn, "user:abc")["difficulty"] == harder.difficulty
    n = conn.execute("SELECT COUNT(*) FROM score_difficulty").fetchone()[0]
    assert n == 1


def test_get_on_absent_table_returns_none():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    assert D.get(conn, "user:x") is None          # table not created yet -> None, not crash
    assert D.get_many(conn, ["user:x"]) == {}
