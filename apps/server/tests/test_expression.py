"""Dynamics and ornaments in the note stream — what the LISTEN preview needs.

Nothing used to read either: every note came back at one hardcoded loudness however the
score was marked, and a trill sounded as a single long note.

The load-bearing rule here is that realizing ornaments is OPT-IN. The same expected-note
stream is what the player is graded against, so if a trill were always spelled out as eight
notes, they'd be marked down for not playing all eight. Listening asks for it; scoring
must not get it.

The second rule: an ornament is a GESTURE, paced by the clock. music21 realizes a trill as
fixed 32nds, so at a slow tempo it came out as a slow wobble; here the trill runs at
``TRILL_NOTE_SEC`` a note whatever the tempo. Grace notes — which music21 hands over with
no duration at all, so they never sounded — take their time from the note they lean on.
"""

import pytest
from music21 import dynamics, expressions, note, stream

from app.scoring.score_pipeline import (
    GRACE_NOTE_SEC,
    MAX_ORNAMENT_NOTES,
    TRILL_NOTE_SEC,
    parse_score,
)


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


# --- raw MusicXML pieces: tempo marks, grace notes and ornaments exactly as an editor
# exports them (music21's own writer can't round-trip a grace note's slash). divisions=4,
# so a quarter is 4 units, an eighth 2, a 16th 1, a half 8.


def _tempo(bpm):
    return (
        '<direction placement="above"><direction-type><metronome><beat-unit>quarter'
        f"</beat-unit><per-minute>{bpm:g}</per-minute></metronome></direction-type>"
        f'<sound tempo="{bpm:g}"/></direction>'
    )


def _n(step, octave, units, typ, extra=""):
    return (
        f"<note><pitch><step>{step}</step><octave>{octave}</octave></pitch>"
        f"<duration>{units}</duration><type>{typ}</type>{extra}</note>"
    )


def _trilled(step, octave, units, typ):
    return _n(step, octave, units, typ, "<notations><ornaments><trill-mark/></ornaments></notations>")


def _grace(step, octave, typ, slash=None):
    mark = "<grace/>" if slash is None else f'<grace slash="{slash}"/>'
    return f"<note>{mark}<pitch><step>{step}</step><octave>{octave}</octave></pitch><type>{typ}</type></note>"


def _rest(units, typ):
    return f"<note><rest/><duration>{units}</duration><type>{typ}</type></note>"


def _xml_piece(tmp_path, *measures, name="raw.musicxml"):
    body = "".join(
        f'<measure number="{i + 1}">'
        + (
            "<attributes><divisions>4</divisions><key><fifths>0</fifths></key>"
            "<time><beats>4</beats><beat-type>4</beat-type></time></attributes>"
            if i == 0
            else ""
        )
        + m
        + "</measure>"
        for i, m in enumerate(measures)
    )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">'
        '<part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>'
        f'<part id="P1">{body}</part></score-partwise>'
    )
    path = tmp_path / name
    path.write_text(xml)
    return str(path)


def _sounding(notes):
    return [n for n in notes if not n.is_rest]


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
        assert sum(n.duration_beats for n in trill) == pytest.approx(1.0)

    def test_the_note_after_an_ornament_keeps_its_place(self, tmp_path):
        notes = parse_score(_trill_piece(tmp_path), ornaments=True)
        after = [n for n in notes if n.beat_start >= 1.0 and not n.is_rest]
        assert after and after[0].pitch_name == "D5"
        assert after[0].beat_start == pytest.approx(1.0)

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


class TestTrillPace:
    """A trill runs at the speed of a hand, not of a note value."""

    @staticmethod
    def _trill_at(tmp_path, bpm):
        # A half-note trill on A4, then a plain B4 — at the given tempo.
        path = _xml_piece(tmp_path, _tempo(bpm) + _trilled("A", 4, 8, "half") + _n("B", 4, 8, "half"))
        notes = _sounding(parse_score(path, ornaments=True))
        return [n for n in notes if n.beat_start < 2.0], [n for n in notes if n.beat_start >= 2.0]

    def test_each_note_of_the_trill_lasts_about_the_same_time_at_any_tempo(self, tmp_path):
        for bpm in (40, 60, 120, 160):
            trill, _ = self._trill_at(tmp_path, bpm)
            seconds = [n.duration_beats * 60 / bpm for n in trill]
            # Not the fixed 32nd (0.125 beat = 0.19 s at 40): every note sits near the
            # target, slow tempo or fast.
            assert all(abs(s - TRILL_NOTE_SEC) < 0.02 for s in seconds), (bpm, seconds)

    def test_a_slow_trill_therefore_has_MORE_notes_than_a_fast_one(self, tmp_path):
        slow, _ = self._trill_at(tmp_path, 40)
        fast, _ = self._trill_at(tmp_path, 160)
        # Same written note, four times the seconds: about four times the notes.
        assert len(slow) > 3 * len(fast)
        # And nowhere near music21's tempo-blind 16 (two beats of 32nds).
        assert len(slow) > 30

    def test_the_trill_alternates_and_resolves_onto_its_own_note(self, tmp_path):
        trill, after = self._trill_at(tmp_path, 60)
        names = [n.pitch_name for n in trill]
        assert names[0] == "A4" and names[-1] == "A4"  # starts and ENDS on the principal
        assert names[1] == "B4"
        assert all(a != b for a, b in zip(names, names[1:]))  # strictly alternating
        # It fills the written value exactly, and the next note is where it always was.
        assert sum(n.duration_beats for n in trill) == pytest.approx(2.0)
        assert after and after[0].pitch_name == "B4"
        assert after[0].beat_start == pytest.approx(2.0)

    def test_a_trill_after_a_tempo_change_runs_at_the_NEW_tempo(self, tmp_path):
        path = _xml_piece(
            tmp_path,
            _tempo(40) + _trilled("A", 4, 8, "half") + _n("B", 4, 8, "half"),
            _tempo(160) + _trilled("A", 4, 8, "half") + _n("B", 4, 8, "half"),
        )
        notes = _sounding(parse_score(path, ornaments=True))
        first = [n for n in notes if n.beat_start < 2.0]
        second = [n for n in notes if 4.0 <= n.beat_start < 6.0]
        assert len(first) > 30
        assert len(second) < len(first) / 3

    def test_grading_is_untouched_by_the_pacing(self, tmp_path):
        path = _xml_piece(tmp_path, _tempo(40) + _trilled("A", 4, 8, "half") + _n("B", 4, 8, "half"))
        assert [n.pitch_name for n in _sounding(parse_score(path))] == ["A4", "B4"]


class TestGraceNotes:
    """A grace note has no time of its own; music21 hands it over at zero length."""

    def test_grading_leaves_the_grace_note_out(self, tmp_path):
        # A zero-length expected note could never be matched — and sitting on its main
        # note's beat it stole that note's onset, marking the note the player DID play as
        # missed. So the graded stream doesn't carry it (nobody is graded on an ornament).
        path = _xml_piece(tmp_path, _grace("B", 4, "16th", "yes") + _n("C", 5, 4, "quarter") + _n("D", 5, 4, "quarter"))
        notes = parse_score(path)
        assert [n.pitch_name for n in notes] == ["C5", "D5"]
        assert notes[0].beat_start == 0.0 and notes[0].duration_beats == 1.0
        assert [n.index for n in notes] == [0, 1]

    def test_listening_sounds_it_on_the_beat_at_the_head_of_its_note(self, tmp_path):
        path = _xml_piece(
            tmp_path,
            _tempo(60) + _grace("B", 4, "16th", "yes") + _n("C", 5, 4, "quarter") + _n("D", 5, 4, "quarter"),
        )
        notes = parse_score(path, ornaments=True)
        assert [n.pitch_name for n in notes] == ["B4", "C5", "D5"]
        grace, main, after = notes
        # The grace takes the beat and a crushed note's worth of clock (at 60, a beat is a
        # second); the main note arrives right after it, shorter by exactly that much.
        assert grace.beat_start == 0.0
        assert grace.duration_beats == pytest.approx(GRACE_NOTE_SEC)
        assert grace.articulation == "legato"  # slurred into its note
        assert main.beat_start == pytest.approx(GRACE_NOTE_SEC)
        assert main.beat_start + main.duration_beats == pytest.approx(1.0)
        # Nothing after it moves.
        assert after.beat_start == pytest.approx(1.0)
        assert [n.index for n in notes] == [0, 1, 2]

    def test_a_crushed_grace_is_paced_by_the_clock(self, tmp_path):
        # At 120 the same crushed grace is the same SECONDS, i.e. twice the beats-per-second.
        path = _xml_piece(tmp_path, _tempo(120) + _grace("B", 4, "16th", "yes") + _n("C", 5, 4, "quarter"))
        grace = parse_score(path, ornaments=True)[0]
        assert grace.duration_beats == pytest.approx(GRACE_NOTE_SEC * 2)

    def test_an_appoggiatura_takes_its_written_value(self, tmp_path):
        # An explicit slash="no" is the long kind: an eighth before a half takes an eighth.
        path = _xml_piece(tmp_path, _tempo(60) + _grace("D", 5, "eighth", "no") + _n("C", 5, 8, "half"))
        grace, main = parse_score(path, ornaments=True)
        assert grace.pitch_name == "D5" and grace.duration_beats == pytest.approx(0.5)
        assert main.beat_start == pytest.approx(0.5)
        assert main.duration_beats == pytest.approx(1.5)

    def test_a_run_of_grace_notes_shares_at_most_half_the_note(self, tmp_path):
        # Three crushed graces (0.24 beat at 60) before a 16th (0.25 beat): they can't
        # swallow it, so they squeeze into its first half and the note keeps the rest.
        path = _xml_piece(
            tmp_path,
            _tempo(60)
            + _grace("F", 5, "16th", "yes")
            + _grace("G", 5, "16th", "yes")
            + _grace("A", 5, "16th", "yes")
            + _n("B", 5, 1, "16th")
            + _n("C", 6, 4, "quarter"),
        )
        notes = parse_score(path, ornaments=True)
        assert [n.pitch_name for n in notes] == ["F5", "G5", "A5", "B5", "C6"]
        graces, main, after = notes[:3], notes[3], notes[4]
        assert sum(g.duration_beats for g in graces) == pytest.approx(0.125)
        assert graces[1].beat_start == pytest.approx(graces[0].beat_start + graces[0].duration_beats)
        assert main.beat_start == pytest.approx(0.125)
        assert main.duration_beats == pytest.approx(0.125)
        assert after.beat_start == pytest.approx(0.25)

    def test_a_grace_before_a_rest_leans_on_the_note_before(self, tmp_path):
        # Nothing after it to take time from: it comes off the tail of the previous note.
        path = _xml_piece(tmp_path, _tempo(60) + _n("C", 5, 4, "quarter") + _grace("B", 4, "16th", "yes") + _rest(4, "quarter"))
        notes = parse_score(path, ornaments=True)
        assert [n.pitch_name for n in notes] == ["C5", "B4", "rest"]
        main, grace, rest = notes
        assert main.beat_start == 0.0
        assert main.duration_beats == pytest.approx(1.0 - GRACE_NOTE_SEC)
        assert grace.beat_start == pytest.approx(1.0 - GRACE_NOTE_SEC)
        assert grace.beat_start + grace.duration_beats == pytest.approx(1.0)
        assert rest.beat_start == pytest.approx(1.0)

    def test_a_grace_at_the_very_end_still_sounds(self, tmp_path):
        path = _xml_piece(tmp_path, _tempo(60) + _n("C", 5, 4, "quarter") + _grace("B", 4, "16th", "yes"))
        notes = parse_score(path, ornaments=True)
        assert [n.pitch_name for n in notes] == ["C5", "B4"]
        assert notes[1].beat_start + notes[1].duration_beats == pytest.approx(1.0)

    def test_a_grace_into_a_trill_leaves_the_trill_its_remaining_time(self, tmp_path):
        path = _xml_piece(tmp_path, _tempo(60) + _grace("B", 4, "16th", "yes") + _trilled("C", 5, 4, "quarter") + _n("D", 5, 4, "quarter"))
        notes = parse_score(path, ornaments=True)
        assert notes[0].pitch_name == "B4"
        trill = [n for n in notes[1:] if n.beat_start < 1.0]
        assert {n.pitch_name for n in trill} == {"C5", "D5"} and len(trill) >= 5
        assert trill[0].beat_start == pytest.approx(GRACE_NOTE_SEC)
        assert trill[-1].beat_start + trill[-1].duration_beats == pytest.approx(1.0)
        assert notes[-1].pitch_name == "D5" and notes[-1].beat_start == pytest.approx(1.0)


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


class TestOrnamentDoSGuards:
    """A catalog score (MuseScore-community) can carry a trill on a note with a vast
    quarterLength, or a near-zero tempo mark. music21 realizes duration/quarterLength
    notes, so either would allocate billions BEFORE the end-of-parse span check. The
    parse must refuse the first outright and bound the second, never OOM."""

    def test_a_vast_trilled_note_is_rejected_before_it_realizes(self, tmp_path):
        # units=4e8 at divisions=4 → quarterLength 1e8, far past MAX_SCORE_BEATS.
        path = _xml_piece(tmp_path, _tempo(120) + _trilled("C", 5, 400_000_000, "whole"))
        with pytest.raises(ValueError):
            parse_score(path, ornaments=True)

    def test_a_near_zero_tempo_does_not_explode_the_trill(self, tmp_path):
        # bpm is clamped for pacing, so a 1e-6 MetronomeMark spells a BOUNDED trill
        # instead of billions of notes — and the parse still succeeds.
        path = _xml_piece(
            tmp_path, _tempo(0.000001) + _trilled("C", 5, 4, "quarter") + _n("D", 5, 4, "quarter")
        )
        notes = parse_score(path, ornaments=True)
        trill = [n for n in notes if n.pitch_name in {"C5", "D5"} and n.beat_start < 1.0]
        assert 3 <= len(trill) <= MAX_ORNAMENT_NOTES

    def test_a_normal_trill_is_unchanged_by_the_cap(self, tmp_path):
        notes = parse_score(_trill_piece(tmp_path), ornaments=True)
        trill = [n for n in notes if n.beat_start < 1.0]
        assert 4 <= len(trill) <= MAX_ORNAMENT_NOTES
