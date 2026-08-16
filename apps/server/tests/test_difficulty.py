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


# --- response invariants: move ONE dimension, the right sub-score must move ----
#
# These are the ground truth available without a syllabus: "sixteenths are harder
# than quarters" is not in dispute, and every bug fixed in the v2 scorer showed up
# first as one of these relations being violated.


def _part(notes, bpm=80, sharps=2, repeats=1, name=None, instrument=None):
    """A single part: notes are (pitch | None | tuple-of-pitches, quarterLength)."""
    from music21 import (chord as m21chord, instrument as m21instrument, key as m21key,
                         meter as m21meter, note as m21note, stream as m21stream,
                         tempo as m21tempo)

    p = m21stream.Part()
    if name:
        p.partName = name
    p.insert(0, instrument() if instrument else m21instrument.Violin())
    p.append(m21key.KeySignature(sharps))
    p.append(m21meter.TimeSignature("4/4"))
    p.append(m21tempo.MetronomeMark(number=bpm))
    for _ in range(repeats):
        for pitch, ql in notes:
            if pitch is None:
                n = m21note.Rest()
            elif isinstance(pitch, tuple):
                n = m21chord.Chord(list(pitch))
            else:
                n = m21note.Note(pitch)
            n.duration.quarterLength = ql
            p.append(n)
    return p


def _score_of(*parts):
    from music21 import stream as m21stream

    s = m21stream.Score()
    for p in parts:
        s.append(p)
    return s


SCALE_UP = [("D4", 1), ("E4", 1), ("F#4", 1), ("G4", 1), ("A4", 1), ("B4", 1), ("C#5", 1), ("D5", 1)]


def test_shorter_note_values_raise_the_speed_dimension():
    quarters = D.analyze(_score_of(_part(SCALE_UP, repeats=4)))
    sixteenths = D.analyze(_score_of(_part([(p, 0.25) for p, _ in SCALE_UP], repeats=4)))
    assert sixteenths.subscores["speed"] > quarters.subscores["speed"]
    assert sixteenths.difficulty > quarters.difficulty


def test_higher_register_raises_the_left_hand_dimension():
    low = D.analyze(_score_of(_part(SCALE_UP, repeats=4)))
    high = D.analyze(_score_of(_part([(p.replace("4", "6").replace("5", "7"), q)
                                      for p, q in SCALE_UP], repeats=4)))
    assert high.subscores["left_hand"] > low.subscores["left_hand"]
    assert high.difficulty > low.difficulty


def test_endurance_tracks_playing_TIME_not_the_measure_count():
    # The v1 bug: endurance counted measures, so 32 thirty-seconds (one measure)
    # scored as LESS tiring than 32 half notes (sixteen measures) — backwards, and
    # it made a fast passage look easier the faster it got.
    halves = D.analyze(_score_of(_part([(p, 2.0) for p, _ in SCALE_UP], repeats=4)))
    thirtyseconds = D.analyze(_score_of(_part([(p, 0.125) for p, _ in SCALE_UP], repeats=4)))
    assert halves.features["play_minutes"] > thirtyseconds.features["play_minutes"]
    assert halves.subscores["endurance"] > thirtyseconds.subscores["endurance"]

    # And the same music played slower takes longer, so it is more tiring, not less.
    fast = D.analyze(_score_of(_part(SCALE_UP, bpm=200, repeats=4)))
    slow = D.analyze(_score_of(_part(SCALE_UP, bpm=40, repeats=4)))
    assert slow.subscores["endurance"] > fast.subscores["endurance"]


def test_repeating_easy_material_does_not_make_it_advanced():
    # Length is a real dimension but a weak one: playing an easy scale for longer
    # must not walk a beginner piece up the ladder.
    short = D.analyze(_score_of(_part(SCALE_UP, repeats=1)))
    long_ = D.analyze(_score_of(_part(SCALE_UP, repeats=32)))
    assert long_.difficulty >= short.difficulty            # longer is not EASIER
    assert long_.difficulty - short.difficulty <= 10       # but it is not a new piece
    assert long_.tier == "Beginner"


def test_multipart_score_is_rated_on_the_part_a_player_reads():
    # The v1 bug: a quartet was rated as its four parts merged, so the number
    # described nobody's job — and every chord in a piano accompaniment counted as
    # a double stop the violinist had to play.
    violin = _part([(p, 0.25) for p, _ in SCALE_UP], repeats=4, name="Violin I")
    from music21 import instrument as m21instrument

    piano = _part([((("C3", "E3", "G3")), 1.0)] * 8, repeats=4, name="Piano",
                  instrument=m21instrument.Piano)

    solo = D.analyze(_score_of(violin))
    duo = D.analyze(_score_of(violin, piano))
    # The violinist's difficulty is the same whether or not an accompanist is printed.
    assert duo.difficulty == solo.difficulty
    assert duo.features["part_name"] == "Violin I"
    assert duo.features["n_parts"] == 2
    # The pianist's chords are NOT the violinist's double stops.
    assert duo.subscores["double_stops"] == 0


def test_a_fermata_is_not_an_ornament():
    # The v1 bug: every entry in .expressions counted, so a chorale line pinned the
    # ornament score for holding its phrase ends.
    from music21 import expressions as m21expressions

    plain = _part(SCALE_UP, repeats=2)
    held = _part(SCALE_UP, repeats=2)
    for n in held.recurse().notes:
        n.expressions.append(m21expressions.Fermata())
    assert D.analyze(_score_of(held)).subscores["ornaments"] == 0
    assert D.analyze(_score_of(held)).difficulty == D.analyze(_score_of(plain)).difficulty

    trilled = _part(SCALE_UP, repeats=2)
    for n in trilled.recurse().notes:
        n.expressions.append(m21expressions.Trill())
    assert D.analyze(_score_of(trilled)).subscores["ornaments"] > 0


# --- provenance: an estimate must never overwrite a human grade ----------------


def test_algorithmic_rescore_never_clobbers_a_human_grade():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    easy = _score(SCORES / "twinkle.musicxml")
    D.store(conn, "pdmx:1", easy)
    assert D.get(conn, "pdmx:1")["provenance"] == D.PROV_ALGORITHM

    # A published grade lands and is marked as such.
    D.set_human_grade(conn, "pdmx:1", 6, D.PROV_SYLLABUS, note="RCM 2021 list B")
    got = D.get(conn, "pdmx:1")
    assert got["grade"] == 6 and got["tier"] == "Intermediate"
    assert got["provenance"] == D.PROV_SYLLABUS
    # The subscores still describe the notation — only the banding was corrected.
    assert got["subscores"] == easy.subscores

    # A later backfill must leave it alone and say it did nothing.
    harder = _score(SHEETS / "val_highreg.musicxml")
    assert D.store(conn, "pdmx:1", harder) is False
    assert D.get(conn, "pdmx:1")["grade"] == 6

    # An untouched piece still re-scores normally.
    D.store(conn, "pdmx:2", easy)
    assert D.store(conn, "pdmx:2", harder) is True
    assert D.get(conn, "pdmx:2")["difficulty"] == harder.difficulty


def test_provenance_column_is_added_to_a_pre_existing_table():
    # The sidecar shipped before provenance existed; upgrading must not require
    # re-scoring the catalog.
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute(D._TABLE)
    conn.execute(
        "INSERT INTO score_difficulty (uid, difficulty, grade, tier, sub_level, label, "
        "subscores, version, updated_at) VALUES ('old:1', 42, 6, 'Intermediate', 'Late', "
        "'Late Intermediate', '{}', 1, 't')"
    )
    conn.commit()
    got = D.get(conn, "old:1")          # ensure_table runs via store/get paths
    D.ensure_table(conn)
    got = D.get(conn, "old:1")
    assert got["grade"] == 6
    assert got["provenance"] == D.PROV_ALGORITHM     # legacy rows read as estimates
