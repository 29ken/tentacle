"""Multi-part selection for the Listen preview's part picker.

The score pipeline grades/plays a SINGLE part (never a flatten of everything).
By default it auto-picks the soloist; the Listen preview can override that with an
explicit ``part_index`` so the player can hear e.g. the piano part. These tests use
a synthesised violin + piano duo so they don't depend on any shipped fixture.
"""

from music21 import instrument, note, stream

from app.scoring.score_pipeline import (
    list_parts,
    parse_score,
    solo_part_index,
)


def _violin_piano_duo(tmp_path):
    """A two-part score: Violin (C5 D5 E5 F5) + Piano (C3 E3 G3 C4). Returns its path."""
    score = stream.Score()

    violin = stream.Part()
    violin.partName = "Violin"
    violin.insert(0, instrument.Violin())
    for n in ("C5", "D5", "E5", "F5"):
        violin.append(note.Note(n, quarterLength=1.0))

    piano = stream.Part()
    piano.partName = "Piano"
    piano.insert(0, instrument.Piano())
    for n in ("C3", "E3", "G3", "C4"):
        piano.append(note.Note(n, quarterLength=1.0))

    score.insert(0, violin)
    score.insert(0, piano)

    path = tmp_path / "duo.musicxml"
    score.write("musicxml", fp=str(path))
    return str(path)


def test_list_parts_names_each_part_in_order(tmp_path):
    path = _violin_piano_duo(tmp_path)
    parts = list_parts(path)
    assert [p["index"] for p in parts] == [0, 1]
    names = [p["name"] for p in parts]
    assert "Violin" in names[0]
    assert "Piano" in names[1]


def test_default_part_is_the_soloist(tmp_path):
    # The violin is the string soloist, so it's graded/played by default.
    path = _violin_piano_duo(tmp_path)
    assert solo_part_index(path) == 0
    default = [n.pitch_name for n in parse_score(path) if not n.is_rest]
    violin = [n.pitch_name for n in parse_score(path, part_index=0) if not n.is_rest]
    assert default == violin == ["C5", "D5", "E5", "F5"]


def test_explicit_part_index_reads_that_part(tmp_path):
    path = _violin_piano_duo(tmp_path)
    piano = [n.pitch_name for n in parse_score(path, part_index=1) if not n.is_rest]
    assert piano == ["C3", "E3", "G3", "C4"]


def test_out_of_range_part_index_falls_back_to_soloist(tmp_path):
    path = _violin_piano_duo(tmp_path)
    violin = [n.pitch_name for n in parse_score(path, part_index=0) if not n.is_rest]
    assert [n.pitch_name for n in parse_score(path, part_index=9) if not n.is_rest] == violin


def test_single_part_score_lists_one_part(tmp_path):
    score = stream.Score()
    part = stream.Part()
    part.partName = "Flute"
    for n in ("G4", "A4", "B4"):
        part.append(note.Note(n, quarterLength=1.0))
    score.insert(0, part)
    path = tmp_path / "solo.musicxml"
    score.write("musicxml", fp=str(path))

    parts = list_parts(str(path))
    assert len(parts) == 1
    assert solo_part_index(str(path)) == 0
    assert [n.pitch_name for n in parse_score(str(path)) if not n.is_rest] == ["G4", "A4", "B4"]
