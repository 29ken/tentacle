"""Play-with-accompaniment: the multi-part fixture the client + server both lean on.

`scores/duet_demo.musicxml` is a shipped 2-part score (Violin + Piano) — the one
multi-part built-in — so the notes endpoints, the part picker, and the client's
accompaniment tests all have a real, correct ensemble to exercise. The score
pipeline already grades ONE part; here we pin that the fixture exposes two DISTINCT
parts and that `?part=` selects between them, which is what the accompaniment path
(play one part, sound the others) is built on.
"""

from pathlib import Path

from app.scoring.score_pipeline import list_parts, parse_score, solo_part_index

FIXTURE = str(Path(__file__).resolve().parent.parent / "scores" / "duet_demo.musicxml")


def test_fixture_has_two_named_parts():
    parts = list_parts(FIXTURE)
    assert [p["index"] for p in parts] == [0, 1]
    assert "Violin" in parts[0]["name"]
    assert "Piano" in parts[1]["name"]


def test_default_part_is_the_violin_soloist():
    # The string soloist is graded/played by default; the piano is the accompaniment.
    assert solo_part_index(FIXTURE) == 0
    default = [n.pitch_name for n in parse_score(FIXTURE) if not n.is_rest]
    violin = [n.pitch_name for n in parse_score(FIXTURE, part_index=0) if not n.is_rest]
    assert default == violin


def test_the_two_parts_are_distinct_timelines():
    violin = [n.pitch_name for n in parse_score(FIXTURE, part_index=0) if not n.is_rest]
    piano = [n.pitch_name for n in parse_score(FIXTURE, part_index=1) if not n.is_rest]
    assert violin and piano
    assert violin != piano
    # The piano line sits below the violin line — a real accompaniment, not a copy.
    assert violin[0].endswith("4") or violin[0].endswith("5")
    assert piano[0].endswith("2") or piano[0].endswith("3")


def test_notes_endpoint_defaults_to_the_soloist_and_lists_parts():
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client:
        got = client.get("/scores/duet_demo/notes").json()
        assert [p["name"] for p in got["parts"]][0].startswith("Violin")
        assert got["part_index"] == 0
        played = [n["pitch_name"] for n in got["notes"] if not n["is_rest"]]
        assert played == [n.pitch_name for n in parse_score(FIXTURE, part_index=0) if not n.is_rest]


def test_notes_endpoint_selects_the_accompaniment_part():
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client:
        got = client.get("/scores/duet_demo/notes?part=1").json()
        assert got["part_index"] == 1
        played = [n["pitch_name"] for n in got["notes"] if not n["is_rest"]]
        assert played == [n.pitch_name for n in parse_score(FIXTURE, part_index=1) if not n.is_rest]
        # The two parts really differ through the HTTP layer, not just in-process.
        solo = client.get("/scores/duet_demo/notes").json()
        assert [n["pitch_name"] for n in solo["notes"]] != [n["pitch_name"] for n in got["notes"]]
