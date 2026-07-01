"""MusicXML parsing / normalization helpers (Phase 1).

A thin layer over music21 that gives the rest of the OMR pipeline a small,
stable vocabulary:

  * ``NoteEvent``   — one flattened, absolute-timed note or rest.
  * ``MeasureInfo`` — per-measure actual vs. expected (bar) duration.
  * ``load_score`` / ``extract_notes`` / ``extract_measures`` / ``normalize``.

Tentacle's OMR target is *monophonic single-staff* string music (see
docs/ARCHITECTURE.md), so we deliberately flatten voices/chords to the top line. That
keeps the validators and the accuracy harness simple and is correct for the
material we actually convert.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from music21 import converter, stream
from music21.chord import Chord
from music21.note import Note, Rest


@dataclass(frozen=True)
class NoteEvent:
    """A single flattened note (or rest) with absolute timing.

    ``onset_ql`` / ``duration_ql`` are in quarterLengths from the start of the
    piece. ``midi`` is None for a rest and the highest pitch for a chord (the
    melody line in single-staff string music). ``pitches`` carries the *full*
    chord low->high (length 1 for a single note, empty for a rest) so a double
    stop can be scored at the pitch level instead of collapsing to its top note.
    """

    measure: int
    onset_ql: float
    duration_ql: float
    midi: int | None  # None => rest; top pitch of a chord
    pitches: tuple[int, ...] = ()  # full chord low->high; () for a rest

    @property
    def is_rest(self) -> bool:
        return self.midi is None


@dataclass(frozen=True)
class MeasureInfo:
    """Actual vs. expected duration for one measure."""

    number: int
    actual_ql: float
    expected_ql: float
    is_pickup: bool

    @property
    def is_complete(self) -> bool:
        # Pickup (anacrusis) measures are intentionally short.
        if self.is_pickup:
            return self.actual_ql <= self.expected_ql + 1e-6
        return abs(self.actual_ql - self.expected_ql) <= 1e-6


def load_score(source: str | Path) -> stream.Score:
    """Parse MusicXML from a file path or a raw XML string into a Score."""
    text = str(source)
    is_path = len(text) < 1024 and not text.lstrip().startswith("<")
    parsed = converter.parse(source if is_path else text, format="musicxml")
    if isinstance(parsed, stream.Score):
        return parsed
    # converter may return a bare Part/Opus; wrap into a Score for uniformity.
    score = stream.Score()
    score.append(parsed)
    return score


def _first_part(score: stream.Score) -> stream.Part:
    parts = list(score.parts)
    if parts:
        return parts[0]
    # No explicit Part wrapper — treat the score itself as the container.
    part = stream.Part()
    for el in score.recurse().getElementsByClass(stream.Measure):
        part.append(el)
    return part if part.getElementsByClass(stream.Measure) else score  # type: ignore[return-value]


def _midi_of(el: Note | Chord) -> int:
    if isinstance(el, Chord):
        # Keep the top (melody) pitch for single-staff string music.
        return max(p.midi for p in el.pitches)
    return el.pitch.midi


def _pitches_of(el: Note | Chord) -> tuple[int, ...]:
    """All MIDI pitches of a note/chord, low->high (a double stop -> two pitches)."""
    if isinstance(el, Chord):
        return tuple(sorted(p.midi for p in el.pitches))
    return (el.pitch.midi,)


def extract_notes(score: stream.Score) -> list[NoteEvent]:
    """Flatten a score to absolute-timed NoteEvents (top line, with rests)."""
    part = _first_part(score)
    events: list[NoteEvent] = []
    for measure in part.getElementsByClass(stream.Measure):
        m_number = measure.number
        m_offset = measure.offset
        for el in measure.notesAndRests:
            onset = float(m_offset + el.offset)
            dur = float(el.duration.quarterLength)
            if isinstance(el, Rest):
                events.append(NoteEvent(m_number, onset, dur, None))
            elif isinstance(el, (Note, Chord)):
                ps = _pitches_of(el)
                events.append(NoteEvent(m_number, onset, dur, ps[-1], ps))
    events.sort(key=lambda e: (e.onset_ql, -1 if e.is_rest else 0))
    return events


def extract_measures(score: stream.Score) -> list[MeasureInfo]:
    """Per-measure actual vs. expected (bar) duration, with pickup detection."""
    part = _first_part(score)
    measures = list(part.getElementsByClass(stream.Measure))
    infos: list[MeasureInfo] = []
    for i, measure in enumerate(measures):
        expected = float(measure.barDuration.quarterLength)
        actual = sum(float(el.duration.quarterLength) for el in measure.notesAndRests)
        # Anacrusis: an explicit pickup (number 0 / padded) or a short opener.
        is_pickup = (
            measure.number == 0
            or float(getattr(measure, "paddingLeft", 0.0) or 0.0) > 0.0
            or (i == 0 and actual < expected - 1e-6)
        )
        infos.append(MeasureInfo(measure.number, actual, expected, is_pickup))
    return infos


def normalize(score: stream.Score) -> str:
    """Round-trip a score through music21 to canonical MusicXML text.

    This collapses engine-specific quirks into one consistent serialization so
    downstream diffing / review behaves the same regardless of source engine.

    ``makeNotation=False`` is deliberate: music21's default notation pass pads
    short measures with rests and fills gaps, which would silently "repair" the
    very OMR errors (dropped notes => underfull measures) the validators must
    catch. We normalize serialization, not musical content.
    """
    exporter = score.write("musicxml", makeNotation=False)
    return Path(exporter).read_text(encoding="utf-8")
