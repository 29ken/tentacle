"""Tests for library.titles — number-bearing, consistent score titles."""

from __future__ import annotations

import pytest

from app.library.titles import (
    compose_title,
    disambiguate_title,
    normalize_title,
    roman_to_int,
)


@pytest.mark.parametrize(
    "raw,expected",
    [
        # The motivating case: a Paganini caprice, however it was spelled.
        ("Caprice no.24", "Caprice No. 24"),
        ("caprice 24", "Caprice No. 24"),
        ("Caprice No 24 in A minor", "Caprice No. 24 in A minor"),
        ("CAPRICE #24", "Caprice No. 24"),
        ("24 Caprices, Op. 1: Caprice 24", "24 Caprices, Op. 1: Caprice No. 24"),
        # Other forms + opus / catalogue numbers. (Form words get canonical casing;
        # other words keep the source casing — we don't risk re-casing names.)
        ("symphony 5", "Symphony No. 5"),
        ("Piano Sonata 14", "Piano Sonata No. 14"),
        ("Violin Concerto op.35", "Violin Concerto Op. 35"),
        ("Nocturne Op 9 No 2", "Nocturne Op. 9 No. 2"),
        ("St Matthew Passion bwv244", "St Matthew Passion BWV 244"),
        ("Eine kleine Nachtmusik, K.525", "Eine kleine Nachtmusik, K. 525"),
        ("String Quartet nr. 3", "String Quartet No. 3"),
        ("Étude 12", "Étude No. 12"),
        # Tidy spacing / leading zeros.
        ("Prelude   No.07", "Prelude No. 7"),
    ],
)
def test_normalize_adds_and_standardizes_numbers(raw, expected):
    assert normalize_title(raw) == expected


def test_normalize_is_idempotent():
    once = normalize_title("caprice 24")
    assert normalize_title(once) == once == "Caprice No. 24"


@pytest.mark.parametrize(
    "raw",
    [
        "Blink 182",          # band, not "Blink No. 182"
        "Sum 41",
        "Maroon 5",
        "Area 51",
        "Apollo 13",
        "Mambo No. 5",        # already canonical; the word isn't a form
        "Symphony in C",      # no number to add
        "Open 24 Hours",      # "op"/"open" must not become "Op."
    ],
)
def test_normalize_leaves_non_works_alone(raw):
    # Either unchanged, or only whitespace-normalized — never gains a bogus "No.".
    out = normalize_title(raw)
    assert "No." not in out or raw.count("No.") == out.count("No.")
    assert out.replace("  ", " ") == raw.replace("  ", " ")


def test_normalize_handles_none_and_empty():
    assert normalize_title(None) == ""
    assert normalize_title("   ") == ""


def test_compose_adds_number_and_opus_when_missing():
    assert compose_title("Caprice", number=24, opus="Op. 1") == "Caprice No. 24, Op. 1"


def test_compose_does_not_double_existing_number():
    # Base already has the number -> don't append another.
    assert compose_title("Caprice No. 24", number=24) == "Caprice No. 24"


def test_compose_appends_movement_name():
    out = compose_title("Sonata", opus=27, number=2, movement_name="Adagio sostenuto")
    assert out == "Sonata No. 2, Op. 27: Adagio sostenuto"


def test_compose_uses_movement_number_when_no_name():
    assert compose_title("24 Caprices", movement_number="24") == "24 Caprices: No. 24"


def test_compose_skips_filename_like_movement():
    assert compose_title("Bagatelle", movement_name="movement 1") == "Bagatelle"


@pytest.mark.parametrize(
    "roman,expected",
    [("III", 3), ("IV", 4), ("XII", 12), ("XXIV", 24), ("XVIIII", 19), ("ix", 9)],
)
def test_roman_to_int(roman, expected):
    assert roman_to_int(roman) == expected


@pytest.mark.parametrize("bad", ["", "Caprice", "12", "ABC", None, "MMM"])
def test_roman_to_int_rejects_non_romans(bad):
    assert roman_to_int(bad) is None


_COLL = "24 Caprices for Solo Violin Op. 1"


@pytest.mark.parametrize(
    "file_title,expected",
    [
        # The motivating PDMX cases: per-file title carries the index.
        ("Caprice 19", "Caprice No. 19"),
        ("Violin Caprice No. 12 in A-Flat Major", "Violin Caprice No. 12 in A-Flat Major"),
        ("III", f"{_COLL}: No. 3"),       # bare Roman -> indexed against the collection
        ("IV", f"{_COLL}: No. 4"),
        ("24", f"{_COLL}: No. 24"),       # bare number
        ("Violin", _COLL),                # no index in the file -> keep the collection name
    ],
)
def test_disambiguate_title(file_title, expected):
    assert disambiguate_title(file_title, _COLL) == expected


def _row(uid: str, title: str) -> dict:
    return {
        "uid": uid, "source": "x", "ext_id": uid.split(":")[1], "title": title,
        "composer": None, "genre": None, "instrument": None, "is_solo": None,
        "n_notes": None, "tempo_bpm": None, "rel_path": uid, "license": None,
    }


def test_retitle_rewrites_stored_titles_and_is_idempotent(tmp_path):
    from app.library import catalog, retitle

    db = tmp_path / "lib.db"
    conn = catalog.connect(db)
    catalog.insert_many(conn, [_row("x:1", "caprice 24"), _row("x:2", "Blink 182")])
    conn.close()

    scanned, changed = retitle.retitle(db_path=db)
    assert (scanned, changed) == (2, 1)  # the caprice changes, the band doesn't

    conn = catalog.connect(db)
    stored = {r["uid"]: r["title"] for r in conn.execute("SELECT uid, title FROM scores")}
    conn.close()
    assert stored == {"x:1": "Caprice No. 24", "x:2": "Blink 182"}

    # Re-running changes nothing (idempotent).
    assert retitle.retitle(db_path=db)[1] == 0
