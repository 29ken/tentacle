"""Dynamics and ornaments in the note stream — what the LISTEN preview needs.

Nothing used to read either: every note came back at one hardcoded loudness however the
score was marked, and a trill sounded as a single long note.

The load-bearing rule here is that realizing ornaments is OPT-IN. The same expected-note
stream is what the player is graded against, so if a trill were always spelled out as eight
notes, they'd be marked down for not playing all eight. Listening asks for it; scoring
must not get it.
"""

from music21 import dynamics, expressions, note, stream

from app.scoring.score_pipeline import parse_score


def _write(part, tmp_path, name="piece.musicxml"):
    score = stream.Score()
    score.append(part)
    path = tmp_path / name
    score.write("musicxml", fp=str(path))
    return str(path)


def _trill_piece(tmp_path):
    """C5 with a trill on it, then a plain D5."""
    part = stream.Part()
    trilled = note.Note("C5", quarterLength=1.0)
    trilled.expressions.append(expressions.Trill())
    part.append(trilled)
    part.append(note.Note("D5", quarterLength=1.0))
    return _write(part, tmp_path)


def _dynamics_piece(tmp_path):
    """Four notes: the first two piano, the last two forte."""
    part = stream.Part()
    part.append(dynamics.Dynamic("p"))
    part.append(note.Note("C5", quarterLength=1.0))
    part.append(note.Note("D5", quarterLength=1.0))
    part.append(dynamics.Dynamic("f"))
    part.append(note.Note("E5", quarterLength=1.0))
    part.append(note.Note("F5", quarterLength=1.0))
    return _write(part, tmp_path, "dyn.musicxml")


class TestOrnaments:
    def test_grading_still_sees_ONE_note_for_a_trill(self, tmp_path):
        # The default. A trill must stay a single expected note, or the player would be
        # graded as having missed the notes of an ornament nobody asked them to spell out.
        notes = parse_score(_trill_piece(tmp_path))
        sounding = [n for n in notes if not n.is_rest]
        assert len(sounding) == 2
        assert sounding[0].pitch_name == "C5"
        assert sounding[0].duration_beats == 1.0

    def test_listening_hears_the_trill_spelled_out(self, tmp_path):
        notes = parse_score(_trill_piece(tmp_path), ornaments=True)
        sounding = [n for n in notes if not n.is_rest]
        assert len(sounding) > 2  # the trill became several notes

        trill = [n for n in sounding if n.beat_start < 1.0]
        assert len(trill) >= 4
        # It alternates between the written note and the step above it.
        assert {n.pitch_name for n in trill} == {"C5", "D5"}
        # And it takes exactly as long as the note it replaced — nothing after it shifts.
        assert sum(n.duration_beats for n in trill) == 1.0

    def test_the_note_after_an_ornament_keeps_its_place(self, tmp_path):
        notes = parse_score(_trill_piece(tmp_path), ornaments=True)
        after = [n for n in notes if n.beat_start >= 1.0 and not n.is_rest]
        assert after and after[0].pitch_name == "D5"
        assert after[0].beat_start == 1.0

    def test_a_piece_without_ornaments_is_unchanged_either_way(self, tmp_path):
        plain = _dynamics_piece(tmp_path)
        assert [n.pitch_name for n in parse_score(plain)] == [
            n.pitch_name for n in parse_score(plain, ornaments=True)
        ]


class TestDynamics:
    def test_reads_the_marked_dynamic_for_each_note(self, tmp_path):
        notes = [n for n in parse_score(_dynamics_piece(tmp_path)) if not n.is_rest]
        by_name = {n.pitch_name: n.velocity for n in notes}
        # piano is quieter than forte — the actual point of the feature.
        assert by_name["C5"] is not None and by_name["E5"] is not None
        assert by_name["C5"] < by_name["E5"]
        # The mark carries forward until the next one.
        assert by_name["C5"] == by_name["D5"]
        assert by_name["E5"] == by_name["F5"]

    def test_an_unmarked_piece_leaves_velocity_unset(self, tmp_path):
        part = stream.Part()
        part.append(note.Note("C5", quarterLength=1.0))
        notes = parse_score(_write(part, tmp_path, "bare.musicxml"))
        assert all(n.velocity is None for n in notes)
