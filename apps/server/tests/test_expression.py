"""Dynamics and ornaments in the note stream — what the LISTEN preview needs.

Nothing used to read either: every note came back at one hardcoded loudness however the
score was marked, and a trill sounded as a single long note.

The load-bearing rule here is that realizing ornaments is OPT-IN. The same expected-note
stream is what the player is graded against, so if a trill were always spelled out as eight
notes, they'd be marked down for not playing all eight. Listening asks for it; scoring
must not get it.
"""

import pytest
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


_RAW_SCORE = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
{bar1}
    </measure>
    <measure number="2">
{bar2}
    </measure>
  </part>
</score-partwise>
"""

_E_FLAT = """      <note>
        <pitch><step>E</step><alter>-1</alter><octave>4</octave></pitch>
        <duration>1</duration><type>quarter</type><accidental>flat</accidental>
      </note>"""

_C = """      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>1</duration><type>quarter</type>
      </note>"""


def _ornamented_d(ornament, accidental_mark=""):
    """A quarter D4 carrying `ornament` (and optionally its own accidental mark)."""
    return f"""      <note>
        <pitch><step>D</step><octave>4</octave></pitch>
        <duration>1</duration><type>quarter</type>
        <notations><ornaments><{ornament} placement="above"/>{accidental_mark}</ornaments></notations>
      </note>"""


def _raw_piece(tmp_path, bar1, bar2, name):
    path = tmp_path / name
    path.write_text(_RAW_SCORE.format(bar1=bar1, bar2=bar2), encoding="utf-8")
    return str(path)


def _accidental_piece(tmp_path):
    """Bar 1: E-flat, a trill on D, a mordent on D, C. Bar 2: a trill on D, then C.

    So the ornaments in bar 1 lean on an E that the bar has already flattened, and the
    one in bar 2 is past the barline, where E is natural again.
    """
    bar1 = "\n".join([_E_FLAT, _ornamented_d("trill-mark"), _ornamented_d("inverted-mordent"), _C])
    bar2 = "\n".join([
        _ornamented_d("trill-mark"),
        _C.replace("<duration>1</duration><type>quarter</type>",
                   "<duration>3</duration><type>half</type><dot/>"),
    ])
    return _raw_piece(tmp_path, bar1, bar2, "bar-accidentals.musicxml")


def _marked_ornament_piece(tmp_path):
    """The same bar, but the trill carries its own natural sign."""
    mark = '<accidental-mark placement="above">natural</accidental-mark>'
    bar1 = "\n".join([
        _E_FLAT,
        _ornamented_d("trill-mark", mark),
        _ornamented_d("inverted-mordent", mark),
        _C,
    ])
    return _raw_piece(tmp_path, bar1, _C, "marked-ornament.musicxml")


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


class TestOrnamentAccidentals:
    """An accidental printed earlier in the bar holds for the rest of it — including
    the notes an ornament sounds. music21 sizes a trill/mordent off the KEY SIGNATURE
    alone, so a bar that had already sounded an E-flat still trilled D against an E
    NATURAL: the preview contradicting an accidental two notes to its left.

    Hand-written MusicXML here rather than music21's writer on purpose — the writer
    prints an <accidental-mark> of its own on every ornament it emits, which is the one
    thing that legitimately overrides the bar (and would hide the bug).
    """

    def test_a_bar_accidental_carries_into_the_trill(self, tmp_path):
        notes = parse_score(_accidental_piece(tmp_path), ornaments=True)
        trill = {n.pitch_name for n in notes if 1.0 <= n.beat_start < 2.0}
        assert trill == {"D4", "E-4"}  # not E natural
        upper = next(n for n in notes if n.pitch_name == "E-4" and n.beat_start > 1.0)
        assert upper.target_hz == pytest.approx(311.13, abs=0.05)

    def test_it_reaches_a_mordent_too(self, tmp_path):
        notes = parse_score(_accidental_piece(tmp_path), ornaments=True)
        mordent = {n.pitch_name for n in notes if 2.0 <= n.beat_start < 3.0}
        assert mordent == {"D4", "E-4"}

    def test_the_accidental_does_not_cross_the_barline(self, tmp_path):
        notes = parse_score(_accidental_piece(tmp_path), ornaments=True)
        next_bar = {n.pitch_name for n in notes if 4.0 <= n.beat_start < 5.0}
        assert next_bar == {"D4", "E4"}  # a new bar, so E is natural again

    def test_an_accidental_mark_on_the_ornament_still_wins(self, tmp_path):
        # A trill drawn with its own natural sign is the composer overriding the bar.
        notes = parse_score(_marked_ornament_piece(tmp_path), ornaments=True)
        trill = {n.pitch_name for n in notes if 1.0 <= n.beat_start < 2.0}
        assert trill == {"D4", "E4"}

    def test_grading_still_sees_one_note(self, tmp_path):
        # The opt-in rule holds: without ornaments the trill is one written note, at
        # its own pitch, whatever the bar's accidentals say.
        sounding = [n for n in parse_score(_accidental_piece(tmp_path)) if not n.is_rest]
        assert [n.pitch_name for n in sounding] == ["E-4", "D4", "D4", "C4", "D4", "C4"]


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
