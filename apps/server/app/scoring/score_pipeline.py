"""Score pipeline (Phase 4): MusicXML -> list[ExpectedNote] + tempo.

The "what should have been played" half. Pure music21; never touches audio.
Adapted from https://github.com/29ken/main-tentacles (engine/score_pipeline.py).

Run standalone:  python -m app.scoring.score_pipeline scores/twinkle.musicxml
"""

from __future__ import annotations

import bisect
import copy
import dataclasses
import itertools
import math
import os
import re
import threading
from collections import OrderedDict
from functools import update_wrapper

from music21 import (
    articulations,
    bar,
    chord,
    converter,
    duration,
    dynamics,
    expressions,
    key,
    meter,
    note,
    spanner,
    stream,
    tempo,
)
from music21 import pitch as m21pitch

from .contract import ExpectedNote

# The longest score span /analyze will accept, in beats. Uploaded MusicXML is a
# trust boundary: a single crafted quarterLength (1e8, inf, nan) sizes every
# downstream beat grid (np.arange in scoring/analysis) into a multi-GB
# allocation. ~40 minutes of music even at 240 bpm — nothing real gets near it,
# and a take is capped at MAX_DECODE_SECONDS regardless.
MAX_SCORE_BEATS = 10_000.0

# music21's converter.parse is the expensive step (hundreds of ms for a real
# piece), and one request used to trigger it up to three times for the SAME file
# (tempo + meter + notes), every request. Parsed scores are cached per
# (path, mtime) and access is serialized — music21 streams lazily build internal
# caches and are not thread-safe — while each public function additionally
# caches its own plain-data output, so warm calls never even take the lock.
_M21_LOCK = threading.Lock()


class _PathMemo:
    """An LRU memo over a function whose first argument is a score path, with
    eviction PER PATH — the one thing functools.lru_cache cannot do.

    The memos below pay off for library and built-in scores, which a class of thirty
    asks for again within seconds; an UPLOADED score lands at a unique temp path that
    is never asked for again, and its parse (tens of MB of music21 objects) has to be
    let go when the request ends. With lru_cache the only way to let one entry go was
    cache_clear(), which dropped every entry — so one pupil's "Get full report" on an
    imported piece sent the other twenty-nine back through converter.parse under the
    global lock, on every upload, for the whole lesson. `forget(path)` drops just the
    temp path's entries and leaves the warm class alone.
    """

    def __init__(self, fn, maxsize: int) -> None:
        self._fn = fn
        self._max = maxsize
        self._data: OrderedDict[tuple, object] = OrderedDict()
        self._lock = threading.Lock()
        update_wrapper(self, fn)

    def __call__(self, *args):
        with self._lock:
            if args in self._data:
                self._data.move_to_end(args)
                return self._data[args]
        # Computed outside the memo's lock: the callers serialise music21 themselves
        # (_M21_LOCK), and holding this lock across a parse would block warm hits on
        # OTHER scores behind a cold one.
        value = self._fn(*args)
        with self._lock:
            self._data[args] = value
            self._data.move_to_end(args)
            while len(self._data) > self._max:
                self._data.popitem(last=False)
        return value

    def forget(self, path: str) -> None:
        with self._lock:
            for key in [k for k in self._data if k[0] == path]:
                del self._data[key]

    def cache_clear(self) -> None:
        with self._lock:
            self._data.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._data)


def _path_memo(maxsize: int):
    return lambda fn: _PathMemo(fn, maxsize)


@_path_memo(maxsize=24)
def _parsed(path: str, _mtime: float):
    # `format` is pinned, not inferred: left to itself music21 picks the parser from
    # the file extension, and an uploaded score's extension is the client's own
    # filename. A body named x.mid would go to the MIDI parser (x.abc, x.krn, x.capx
    # likewise), and none of the pre-parse guards in scorefile.py — the `<note` count
    # above all — know how to bound anything but MusicXML. Everything this app ever
    # parses IS MusicXML (plain or .mxl; the subconverter tells them apart itself).
    #
    # No pickle either. music21 otherwise freezes every parse to a gzipped pickle
    # under its scratch dir and thaws it straight back, which costs about as much
    # again in time and memory as the parse it was meant to save, and nothing here
    # ever benefits: an upload's temp path is unique per request, so its pickle can
    # never be found again, and it is never deleted — one orphan per upload for the
    # life of the container. The memo on this function is the cache.
    return converter.parse(path, format="musicxml", forceSource=True, storePickle=False)


def _mtime(path: str) -> float:
    try:
        return os.path.getmtime(path)
    except OSError:
        return -1.0

# Expressive intonation — cents SHARP a leading tone may legitimately be played.
# A leading tone that actually resolves up to its tonic earns the full allowance;
# a 7th degree that doesn't (descending / held in harmony) earns less.
LEADING_TONE_BONUS = 12.0       # resolves up by a semitone -> true leading tone
LEADING_TONE_BONUS_WEAK = 6.0   # 7th degree, but not functioning as a leading tone

# Part names that look like the string soloist in a multi-part score.
_SOLO_PART_HINT = re.compile(r"violin|viola|violoncello|cello|solo|lead|melody", re.IGNORECASE)


def _part_label(part) -> str:
    """A human name for a part — its name, abbreviation, or instrument; "" if none."""
    names = [part.partName or "", part.partAbbreviation or ""]
    try:
        inst = part.getInstrument(returnDefault=False)
        if inst is not None:
            names.append(inst.instrumentName or "")
    except Exception:
        pass
    for n in names:
        if n and n.strip():
            return n.strip()
    return ""


def _solo_part_index(score) -> int:
    """Index into ``score.parts`` of the part to grade/play by default.

    Most solo repertoire ships as violin + piano; flattening the whole score would
    interleave accompaniment into the expected stream and grade the player against
    music they were never meant to play. So we prefer a part whose name/instrument
    looks like the string soloist, then the first part with any notes. 0 for a
    single-part score.
    """
    parts = list(getattr(score, "parts", []) or [])
    if len(parts) <= 1:
        return 0
    for i, part in enumerate(parts):
        if _SOLO_PART_HINT.search(_part_label(part)):
            return i
    for i, part in enumerate(parts):
        if part.recurse().notes.first() is not None:
            return i
    return 0


def _select_part(score, part_index: int | None = None):
    """The stream to grade/play: one part, never a flatten of everything.

    Single-part scores pass through unchanged. ``part_index`` (when in range) picks
    an explicit part — the player choosing e.g. the piano part in the Listen preview;
    otherwise the default soloist (:func:`_solo_part_index`) is used.
    """
    parts = list(getattr(score, "parts", []) or [])
    if len(parts) <= 1:
        return score
    if part_index is not None and 0 <= part_index < len(parts):
        return parts[part_index]
    return parts[_solo_part_index(score)]


def _select_solo_part(score):
    """The default soloist part — shim for callers that don't pick a part (tempo /
    repeat extraction, which read score-global marks off the graded part)."""
    return _select_part(score, None)


@_path_memo(maxsize=48)
def _list_parts_cached(musicxml_path: str, _file_mtime: float) -> tuple[tuple[int, str], ...]:
    with _M21_LOCK:
        score = _parsed(musicxml_path, _file_mtime)
        parts = list(getattr(score, "parts", []) or [])
        out = tuple((i, _part_label(p) or f"Part {i + 1}") for i, p in enumerate(parts))
        return out or ((0, "Part 1"),)  # single-stream scores expose no .parts


def list_parts(musicxml_path) -> list[dict]:
    """Every instrument part of a score as ``[{"index", "name"}]`` in score order —
    lets the Listen preview offer a part picker (violin part, piano part, …). A
    single-part score yields one entry."""
    path = str(musicxml_path)
    return [{"index": i, "name": name} for i, name in _list_parts_cached(path, _mtime(path))]


def solo_part_index(musicxml_path) -> int:
    """Index of the part graded/played by default (see :func:`_solo_part_index`)."""
    path = str(musicxml_path)
    with _M21_LOCK:
        return _solo_part_index(_parsed(path, _mtime(path)))


def parse_score(
    musicxml_path: str,
    annotate_expressive: bool = False,
    part_index: int | None = None,
    ornaments: bool = False,
) -> list[ExpectedNote]:
    """Read a MusicXML file and return the ordered list of expected notes.

    ``annotate_expressive=True`` also tags leading tones with a per-note sharp
    allowance (key + scale-degree + resolution analysis). Opt-in because the key
    analysis isn't free — the expressive grading path turns it on.

    ``part_index`` selects which instrument part to read (default: the soloist —
    see :func:`_select_part`).

    ``ornaments=True`` spells trills / mordents / turns out into the notes they sound,
    paced by the clock (see ``TRILL_NOTE_SEC``), and gives grace notes the time they
    steal from the note they lean on. Opt-in, and deliberately OFF for grading: this
    same stream is what the player is marked against, so realizing a trill would demand
    they play all eight notes of it. The listen-only preview turns it on so an ornament
    is actually heard. Grace notes are left out of the graded stream either way — see
    the loop in :func:`_parse_score_uncached`.
    """
    path = str(musicxml_path)
    cached = _parse_score_cached(path, _mtime(path), annotate_expressive, part_index, ornaments)
    # Hand each caller its own note objects so the cached list stays pristine.
    return [dataclasses.replace(n) for n in cached]


@_path_memo(maxsize=48)
def _parse_score_cached(
    musicxml_path: str,
    _file_mtime: float,
    annotate_expressive: bool,
    part_index: int | None,
    ornaments: bool = False,
) -> list[ExpectedNote]:
    with _M21_LOCK:
        return _parse_score_uncached(
            musicxml_path, _file_mtime, annotate_expressive, part_index, ornaments
        )


# Ornament pacing. A trill or a grace note is a physical gesture, so its speed lives in
# SECONDS, not in note values: a trill is about as fast in an Adagio as in an Allegro.
# music21 realizes a trill as fixed 32nds (an eighth of a quarter) whatever the tempo —
# at quarter = 60 that is 8 notes a second and at 40 barely 5, a slow wobble rather than
# a trill. So every realized ornament is re-paced from the tempo in force at its beat.
TRILL_NOTE_SEC = 0.08     # one note of the alternation: ~12 a second, a comfortable trill
ORNAMENT_NOTE_SEC = 0.08  # the quick notes of a mordent / turn are at most this long
GRACE_NOTE_SEC = 0.08     # a crushed (acciaccatura) grace note
DEFAULT_BPM = 120.0       # what an unmarked score plays at (see ``get_tempo_bpm``)
# The most notes ONE ornament may realize to. music21 builds duration/quarterLength Note
# objects, so a trill/turn on a note with a vast quarterLength — or paced by a near-zero
# tempo — would allocate billions here, before the span check downstream can reject the
# score. No real ornament comes near this; the cap only ever bites a degenerate note.
MAX_ORNAMENT_NOTES = 512


def _beats(seconds: float, bpm: float) -> float:
    """How many quarter-note beats ``seconds`` lasts at ``bpm``."""
    return seconds * bpm / 60.0


def _realize_ornament(element, key_sig, bpm: float, dur_beats: float, in_force=None):
    """The notes a trill / mordent / turn actually sounds, as ``(pitch_name, hz,
    duration_beats)`` triples filling exactly ``dur_beats`` — or None if the note carries
    no ornament (or music21 can't realize it, e.g. an ornament on a chord).

    Realizing is deliberately OPT-IN (see ``parse_score``): the same expected-note stream
    grades the player, and a trill spelled out as eight notes is eight notes they'd then be
    expected to play. The listen-only preview asks for it; scoring does not.

    ``bpm`` is the tempo at the note, which sets how FAST the ornament runs (see
    ``TRILL_NOTE_SEC``); ``dur_beats`` is the time the note actually has — its written
    value, less anything a grace note took from its head. ``in_force`` is the bar's
    accidentals at the note (see :func:`_respell_ornament`).
    """
    exprs = getattr(element, "expressions", None) or []
    if dur_beats <= 0 or not any(isinstance(e, expressions.Ornament) for e in exprs):
        return None
    # Pace the ornament by the clock, not the note value. On a COPY: ``element`` belongs
    # to the cached parse, which must stay pristine.
    src = copy.deepcopy(element)
    quick = _beats(ORNAMENT_NOTE_SEC, bpm)
    # Floor each ornament note's length so ONE ornament can never realize to more than
    # MAX_ORNAMENT_NOTES notes (music21 builds duration/quarterLength of them). For a real
    # note this floor sits far below `quick`, so `max(min_note, min(ql, quick))` leaves the
    # pacing exactly as before; it only lifts the length — and caps the count — for a note
    # whose duration is degenerate.
    min_note = dur_beats / MAX_ORNAMENT_NOTES
    for e in src.expressions:
        ql = getattr(e, "quarterLength", None)
        if ql is not None:
            e.quarterLength = max(min_note, min(ql, quick))
    try:
        out = expressions.realizeOrnaments(src, keySig=key_sig)
    except Exception:
        return None  # an ornament music21 won't realize — sound the plain note
    if not out or len(out) <= 1:
        return None
    if in_force is not None:
        out = _respell_ornament(out, element, in_force)
    if any(isinstance(e, expressions.Trill) for e in exprs):
        return _trill_notes(out[0], out[1], bpm, dur_beats)
    # music21 spans the WRITTEN value; fit the figure to the time the note has.
    written = sum(float(n.quarterLength) for n in out)
    scale = dur_beats / written if written > 0 else 1.0
    return [
        (n.nameWithOctave, round(n.pitch.frequency, 3), float(n.quarterLength) * scale)
        for n in out
    ]


def _trill_notes(main, aux, bpm: float, dur_beats: float) -> list[tuple[str, float, float]]:
    """A trill as equal notes alternating ``main`` and ``aux`` at ``TRILL_NOTE_SEC``
    apiece, filling ``dur_beats`` exactly. music21's realization supplies the pair, so
    the auxiliary carries the key's (or the bar's, or the trill's own) accidental. An odd
    count, so the trill ends back on the principal note the way a played one resolves,
    never hanging on the upper neighbour."""
    seconds = dur_beats * 60.0 / bpm
    count = max(3, round(seconds / TRILL_NOTE_SEC))
    if count % 2 == 0:
        count += 1
    if count > MAX_ORNAMENT_NOTES:  # cap a degenerate note; keep the count odd
        count = MAX_ORNAMENT_NOTES - 1 if MAX_ORNAMENT_NOTES % 2 == 0 else MAX_ORNAMENT_NOTES
    each = dur_beats / count
    pair = (
        (main.nameWithOctave, round(main.pitch.frequency, 3)),
        (aux.nameWithOctave, round(aux.pitch.frequency, 3)),
    )
    return [(name, hz, each) for name, hz in itertools.islice(itertools.cycle(pair), count)]


def _grace_beats(grace, bpm: float) -> float:
    """How long a grace note sounds, in beats at ``bpm``. A crushed acciaccatura is
    ``GRACE_NOTE_SEC`` by the clock. An appoggiatura is worth its written value — but only
    an explicit ``slash="no"`` reads as one: music21 imports a bare ``<grace/>`` as slashed,
    so a plain grace mark is taken as the crushed kind."""
    d = grace.duration
    if getattr(d, "slash", True) is False:
        try:
            ql = float(duration.convertTypeToQuarterLength(d.type, d.dots))
            if ql > 0:
                return ql
        except Exception:
            pass
    return _beats(GRACE_NOTE_SEC, bpm)


def _alter_of(accidental) -> float:
    return float(accidental.alter) if accidental is not None else 0.0


def _respell_ornament(realized, element, in_force):
    """Re-spell an ornament's notes with the accidentals in force in its bar.

    music21 builds a trill/mordent/turn's auxiliary note from the KEY SIGNATURE alone
    (``Trill.resolveOrnamentalPitches`` transposes by an interval sized off the key), so a
    bar that had already sounded an E-flat still trilled D against an E NATURAL — the
    ornament ignoring an accidental printed two notes to its left. Notation says an
    accidental holds for the rest of the bar at that octave, and the notes an ornament
    sounds are no exception, so the auxiliary follows it.

    ``in_force`` maps (step, octave) -> the accidental last sounded at that pitch in this
    bar (None = natural), which already folds in the key signature: music21 gives every
    parsed note the accidental its MusicXML ``alter`` implies, printed or not.

    An ornament carrying its OWN accidental mark (MusicXML ``<accidental-mark>``, e.g. a
    trill drawn with a natural over it) is the composer overriding exactly this rule, so
    those are left exactly as music21 realized them.
    """
    marked = any(
        getattr(e, "accidental", None) is not None
        for e in (getattr(element, "expressions", None) or [])
        if isinstance(e, expressions.Ornament)
    )
    if marked:
        return realized
    for sub in realized:
        p = getattr(sub, "pitch", None)
        if p is None or p.octave is None:
            continue
        key_ = (p.step, p.octave)
        if key_ not in in_force:
            continue
        want = in_force[key_]
        if _alter_of(want) == _alter_of(p.accidental):
            continue
        p.accidental = copy.deepcopy(want) if want is not None else None
    return realized


def _parse_score_uncached(
    musicxml_path: str,
    file_mtime: float,
    annotate_expressive: bool,
    part_index: int | None = None,
    ornaments: bool = False,
) -> list[ExpectedNote]:
    score = _parsed(musicxml_path, file_mtime)
    solo = _select_part(score, part_index)
    flat = solo.flatten()  # the chosen part's notes/rests in time order

    # Measure boundaries: (offset, printed number) per bar, from the graded part.
    # flatten() can lose per-element measureNumber, so we map by offset instead.
    bounds: list[tuple[float, int]] = []
    try:
        for m in solo.recurse().getElementsByClass(stream.Measure):
            off = float(m.getOffsetInHierarchy(solo))
            num = int(m.number) if m.number is not None else 0
            if not any(abs(off - o) < 1e-6 for o, _ in bounds):  # first voice only
                bounds.append((off, num))
        bounds.sort()
        # Some files leave every bar unnumbered (all 0): renumber sequentially
        # from 1 so weakest-measure coaching still names real positions.
        if len(bounds) > 1 and len({n for _, n in bounds}) <= 1:
            bounds = [(off, i + 1) for i, (off, _) in enumerate(bounds)]
    except Exception:
        bounds = []

    def measure_for(beat: float) -> int | None:
        if not bounds:
            return None
        num = bounds[0][1]
        for off, n in bounds:
            if off <= beat + 1e-6:
                num = n
            else:
                break
        return num

    # Slur spans, as [start_beat, end_beat] on the flat clock. A music21 Slur stores
    # only its endpoints, so we mark every note whose onset falls inside the span as
    # legato (slurred). The spanner references the same Note objects that flatten()
    # re-exposes, so we map them to their flat offset by identity.
    flat_offset = {id(el): float(el.offset) for el in flat.notesAndRests}
    slur_ranges: list[tuple[float, float]] = []
    try:
        for sp in solo.recurse().getElementsByClass(spanner.Slur):
            offs = [flat_offset[id(e)] for e in sp.getSpannedElements() if id(e) in flat_offset]
            if offs:
                slur_ranges.append((min(offs), max(offs)))
    except Exception:
        slur_ranges = []

    # Dynamics (p, mf, ff …) as (beat, loudness) pairs — the mark in force from that beat.
    # music21 scores each mark on a 0-1 scale (pp .25 … mf .55 … ff .85), which is exactly
    # what the melody player wants for note loudness. Nothing read these before, so every
    # note sounded at one hardcoded volume however the score was marked.
    #
    # ponytail: the printed MARKS only. A hairpin (cresc./dim.) therefore steps at the mark
    # it resolves to instead of ramping through it — ramp it when that's actually missed.
    dyn_marks: list[tuple[float, float]] = []
    try:
        for d in solo.recurse().getElementsByClass(dynamics.Dynamic):
            scalar = getattr(d, "volumeScalar", None)
            if scalar:
                dyn_marks.append((float(d.getOffsetInHierarchy(solo)), float(scalar)))
        dyn_marks.sort()
    except Exception:
        dyn_marks = []

    def velocity_for(beat: float) -> float | None:
        """The dynamic in force at this beat, or None before the first mark (and in a
        piece with no marks at all) — the player falls back to its own default."""
        vel: float | None = None
        for off, scalar in dyn_marks:
            if off <= beat + 1e-6:
                vel = scalar
            else:
                break
        return vel

    # The key decides which note a trill/mordent leans on, so realizing needs it...
    key_sig = None
    if ornaments:
        try:
            key_sig = solo.recurse().getElementsByClass(key.KeySignature).first()
        except Exception:
            key_sig = None
    # ...and the tempo decides how FAST it runs (see TRILL_NOTE_SEC). The map is in the
    # notes' own beat space (offsets are global in every flattened stream of a score).
    tempo_map: tuple[tuple[float, float], ...] = ()
    if ornaments:
        try:
            tempo_map = _get_tempo_map_uncached(musicxml_path, file_mtime)
        except Exception:
            tempo_map = ()

    def bpm_at(beat: float) -> float:
        """The quarter-note bpm in force at this beat. An unmarked score runs at
        DEFAULT_BPM — the same figure ``get_tempo_bpm`` hands the player."""
        bpm = tempo_map[0][1] if tempo_map else DEFAULT_BPM
        for off, value in tempo_map:
            if off <= beat + 1e-6:
                bpm = value
            else:
                break
        # Clamp to an audio-sane band before it PACES anything: a catalog score can carry a
        # near-zero (or absurd) MetronomeMark, and the ornament realizer divides by this to
        # size its note list — a 1e-6 bpm would spell one trill into billions of notes.
        return min(400.0, max(20.0, bpm))

    # …and so does the bar, which the key signature can't tell us: an accidental printed
    # earlier in the bar holds for the rest of it, ornaments included (see
    # _respell_ornament). Every sounded pitch in time order, to read that off.
    sounded: list[tuple[float, tuple]] = []
    if ornaments:
        try:
            # Sorted by offset ALONE: two voices can share one, and pitches don't
            # sort against each other.
            sounded = sorted(
                ((float(el.offset), tuple(el.pitches)) for el in flat.notes),
                key=lambda item: item[0],
            )
        except Exception:
            sounded = []
    sounded_at = [off for off, _ in sounded]

    def accidentals_at(beat: float) -> dict[tuple[str, int], m21pitch.Accidental | None]:
        """The accidental in force at each (step, octave) by `beat`, within its bar."""
        bar_start = 0.0
        for off, _ in bounds:
            if off <= beat + 1e-6:
                bar_start = off
            else:
                break
        lo = bisect.bisect_left(sounded_at, bar_start - 1e-6)
        hi = bisect.bisect_right(sounded_at, beat + 1e-6)
        in_force: dict[tuple[str, int], m21pitch.Accidental | None] = {}
        for _, pitches in sounded[lo:hi]:
            for p in pitches:
                if p.octave is not None:
                    in_force[(p.step, p.octave)] = p.accidental
        return in_force

    def articulation_for(element, beat: float) -> str:
        # Staccatissimo/Spiccato subclass Staccato in music21, so this catches them too.
        arts = getattr(element, "articulations", [])
        if any(isinstance(a, articulations.Staccato) for a in arts):
            return "staccato"
        if any(lo - 1e-6 <= beat <= hi + 1e-6 for lo, hi in slur_ranges):
            return "legato"
        if any(isinstance(a, articulations.Tenuto) for a in arts):
            return "legato"
        return ""

    # Consolidate ties before emitting notes. A tie ("<tied/>", music21 ``note.tie``)
    # joins two SAME-pitch notes into one sustained sound — unlike a slur (different
    # pitches, played legato but re-bowed, handled above via ``slur_ranges``). music21
    # exposes each tied note separately, so without this a tie sounds TWICE (the melody
    # player re-attacks the second note) instead of being held. ``stripTies`` merges
    # each tie group into a single note with the summed duration; ``matchByPitch`` keeps
    # it to genuine ties. Done after the slur/measure lookups are read off ``flat`` (the
    # Slur spanner references the original Note objects); the merged note keeps its
    # group's start offset, so ``measure_for`` / ``articulation_for`` by beat still land.
    try:
        sounding = flat.stripTies(matchByPitch=True)
    except Exception:
        sounding = flat

    expected: list[ExpectedNote] = []
    idx = 0

    def emit(
        pitch_name: str,
        hz: float,
        beat: float,
        dur: float,
        measure: int | None,
        art: str,
        vel: float | None,
        chord_names: list[str] | None = None,
        chord_hzs: list[float] | None = None,
    ) -> None:
        nonlocal idx
        expected.append(
            ExpectedNote(
                index=idx,
                pitch_name=pitch_name,
                target_hz=hz,
                beat_start=beat,
                duration_beats=dur,
                is_rest=False,
                chord_names=chord_names or [],
                chord_hzs=chord_hzs or [],
                measure=measure,
                articulation=art,
                velocity=vel,
            )
        )
        idx += 1

    def emit_element(el, beat: float, dur: float, measure, art: str, vel) -> None:
        """A Note or Chord element as one expected note."""
        if isinstance(el, chord.Chord):
            # A double stop / chord — every simultaneous pitch, sorted low->high; the
            # primary mirrors the lowest pitch.
            pitches = sorted(el.pitches, key=lambda p: p.frequency)
            names = [p.nameWithOctave for p in pitches]
            hzs = [round(p.frequency, 3) for p in pitches]
            emit(names[0], hzs[0], beat, dur, measure, art, vel, names, hzs)
        else:
            emit(el.nameWithOctave, round(el.pitch.frequency, 3), beat, dur, measure, art, vel)

    # Grace notes waiting for the note they lean on (the Listen stream only — see below).
    graces: list = []

    def sound_graces(beat: float, budget: float, measure, vel) -> None:
        """Sound the pending grace notes back to back from ``beat`` — a crushed one at
        GRACE_NOTE_SEC, an appoggiatura at its written value — squeezed to fit ``budget``
        so a run of them can't swallow the note they lean on. Slurred into what follows."""
        wants = [_grace_beats(g, bpm_at(beat)) for g in graces]
        total = sum(wants)
        if total > budget > 0:
            wants = [w * budget / total for w in wants]
        off = beat
        for g, w in zip(graces, wants):
            emit_element(g, off, w, measure, "legato", vel)
            off += w
        graces.clear()

    def lean_back() -> None:
        """Grace notes with nothing after them to lean on (a rest, the end of the piece)
        take their time from the tail of the note before, if it runs right up to them.
        With no such note they stay unheard, as they always were."""
        beat = float(graces[0].offset)
        prev = expected[-1] if expected else None
        if prev is None or prev.is_rest or abs(prev.beat_start + prev.duration_beats - beat) > 1e-6:
            graces.clear()
            return
        wants = sum(_grace_beats(g, bpm_at(beat)) for g in graces)
        take = min(wants, prev.duration_beats / 2)
        prev.duration_beats -= take
        sound_graces(prev.beat_start + prev.duration_beats, take, prev.measure, prev.velocity)

    for element in sounding.notesAndRests:
        beat_start = float(element.offset)
        duration_beats = float(element.quarterLength)
        # Reject a hostile magnitude BEFORE anything sizes an array by it — chiefly the
        # ornament realizer below, which builds duration/quarterLength notes. The span
        # check at the end of parse catches the same scores, but only AFTER that
        # allocation has already happened. Non-finite or negative timing is unplayable;
        # a single note longer than the whole allowed score can only be a crafted payload.
        if (
            not (math.isfinite(beat_start) and math.isfinite(duration_beats))
            or beat_start < 0
            or duration_beats < 0
            or beat_start + duration_beats > MAX_SCORE_BEATS
        ):
            raise ValueError(
                f"unplayable note timing at beat {beat_start} "
                f"({beat_start + duration_beats:.0f} beats)"
            )
        measure = measure_for(beat_start)

        if getattr(element.duration, "isGrace", False):
            # A grace note has no time of its own — it steals from a neighbour. The GRADED
            # stream leaves it out: zero-length, it could never be matched, and sitting on
            # its main note's beat it took that note's onset in the anchor match, so the
            # note the player DID play was marked missed. Like a trill, a grace note is an
            # ornament nobody is graded on. Listening realizes it against the next note.
            if ornaments and isinstance(element, (note.Note, chord.Chord)):
                graces.append(element)
            continue

        if isinstance(element, note.Rest):
            if graces:
                lean_back()
            expected.append(
                ExpectedNote(
                    index=idx,
                    pitch_name="rest",
                    target_hz=0.0,
                    beat_start=beat_start,
                    duration_beats=duration_beats,
                    is_rest=True,
                    measure=measure,
                )
            )
            idx += 1
            continue

        if not isinstance(element, (note.Note, chord.Chord)):
            continue

        art = articulation_for(element, beat_start)
        vel = velocity_for(beat_start)

        if graces:
            # The grace notes take the HEAD of this note: they sound on its beat and the
            # note itself arrives a moment late and shorter, so nothing after it shifts.
            # A group gets at most half the note.
            before = len(expected)
            sound_graces(beat_start, duration_beats / 2, measure, vel)
            stolen = sum(n.duration_beats for n in expected[before:])
            beat_start += stolen
            duration_beats -= stolen

        if isinstance(element, note.Note):
            # A trill/mordent/turn is ONE written note that sounds as many. Spell it out so
            # the preview actually plays the ornament instead of a plain long note — paced
            # by the clock (see TRILL_NOTE_SEC), spelled with the bar's accidentals (see
            # _respell_ornament) and fitted to the note's time exactly, so nothing after
            # it shifts.
            realized = (
                _realize_ornament(
                    element, key_sig, bpm_at(beat_start), duration_beats, accidentals_at(beat_start)
                )
                if ornaments
                else None
            )
            if realized:
                off = beat_start
                for name, hz, sub_dur in realized:
                    emit(name, hz, off, sub_dur, measure, art, vel)
                    off += sub_dur
                continue

        emit_element(element, beat_start, duration_beats, measure, art, vel)

    if graces:
        lean_back()  # graces after the last note: onto its tail

    # Validate what the upload claims before anything downstream sizes an array
    # by it (see MAX_SCORE_BEATS). Raising here surfaces as the route's 400
    # ("couldn't read that score"), not a 500.
    span = 0.0
    for n in expected:
        if (
            not (math.isfinite(n.beat_start) and math.isfinite(n.duration_beats))
            or n.beat_start < 0
            or n.duration_beats < 0
        ):
            raise ValueError(f"unplayable note timing at note {n.index}")
        span = max(span, n.beat_start + n.duration_beats)
    if span > MAX_SCORE_BEATS:
        raise ValueError(f"score spans {span:.0f} beats — too long to analyze")

    if annotate_expressive:
        _annotate_leading_tones(score, expected)
    return expected


def _annotate_leading_tones(score, expected: list[ExpectedNote]) -> None:
    """Tag each melodic note that is a leading tone with a sharp allowance.

    Two kinds (adapted from 29ken/main-tentacles):
      * the DIATONIC leading tone — the key's 7th degree (e.g. F# in G major);
      * a CHROMATIC / secondary leading tone — an out-of-key note that resolves up
        by a semitone (e.g. D#->E tonicising E).
    A note that genuinely resolves UP earns the full allowance; a 7th degree that
    doesn't earns less. Chords are skipped (leading-tone tendency is melodic).
    """
    try:
        key = score.analyze("key")
    except Exception:
        return
    tonic_pc = key.tonic.pitchClass
    scale_pcs = {p.pitchClass for p in key.pitches}

    melodic = [n for n in expected if not n.is_rest and not n.is_chord]
    try:
        pitches = [m21pitch.Pitch(n.pitch_name) for n in melodic]
    except Exception:
        return
    for i, n in enumerate(melodic):
        pc = pitches[i].pitchClass
        semis_above_tonic = (pc - tonic_pc) % 12
        resolves_up = i + 1 < len(melodic) and pitches[i + 1].midi - pitches[i].midi == 1
        if semis_above_tonic == 11:  # 7th degree = leading tone
            if resolves_up:
                n.expressive_bonus, n.expressive_role = LEADING_TONE_BONUS, "leading tone"
            else:
                n.expressive_bonus, n.expressive_role = LEADING_TONE_BONUS_WEAK, "leading tone (unresolved)"
        elif pc not in scale_pcs and resolves_up:  # chromatic secondary leading tone
            n.expressive_bonus, n.expressive_role = LEADING_TONE_BONUS, "secondary leading tone"


def get_tempo_bpm(musicxml_path: str, default_bpm: float = 120.0) -> float:
    """The score's tempo in QUARTER-NOTE bpm, or ``default_bpm`` if unreadable.

    Quarter-note bpm because every beat in this engine (``ExpectedNote.beat_start``,
    the live timeline, the metronome) is a quarterLength — so a "half = 60" marking
    must come back as 120, not 60. Real-world scores also carry marks with no
    usable number at all (e.g. ``<per-minute>ca. 60</per-minute>`` parses to
    ``number=None``); those are skipped rather than crashing.
    """
    path = str(musicxml_path)
    found = _tempo_cached(path, _mtime(path))
    return found if found is not None else default_bpm


@_path_memo(maxsize=64)
def _tempo_cached(musicxml_path: str, file_mtime: float) -> float | None:
    with _M21_LOCK:
        score = _parsed(musicxml_path, file_mtime)
        for mark in score.flatten().getElementsByClass(tempo.MetronomeMark):
            bpm = mark.getQuarterBPM()  # beat-unit-corrected; None if no usable number
            if bpm is None:
                bpm = mark.number
            if bpm is not None and bpm > 0:
                return float(bpm)
    return None


def get_tempo_map(musicxml_path: str) -> list[list[float]]:
    """Every tempo mark as ``[beat, quarter_bpm]`` pairs, in the soloist's beat space.

    Where ``get_tempo_bpm`` returns only the opening tempo, this keeps EVERY
    metronome mark with the beat it takes effect at, so a client can vary playback
    tempo mid-piece instead of dragging the whole piece at one speed. Quarter-note
    bpm (so a ``half = 60`` mark comes back as 120), matching ``ExpectedNote.beat_start``.

    The first usable mark is pinned to beat 0 (its tempo is in force from the top
    even if the marking is printed a beat in); consecutive marks with the same
    effective tempo are coalesced. Returns ``[]`` when no mark carries a usable
    number — and, like the repeats, on any parse failure (a silent fallback to a
    single tempo is the safe behavior).
    """
    path = str(musicxml_path)
    return [list(pair) for pair in _tempo_map_cached(path, _mtime(path))]


@_path_memo(maxsize=64)
def _tempo_map_cached(
    musicxml_path: str, file_mtime: float
) -> tuple[tuple[float, float], ...]:
    with _M21_LOCK:
        try:
            return _get_tempo_map_uncached(musicxml_path, file_mtime)
        except Exception:
            return ()


def _get_tempo_map_uncached(
    musicxml_path: str, file_mtime: float
) -> tuple[tuple[float, float], ...]:
    score = _parsed(musicxml_path, file_mtime)
    solo = _select_solo_part(score)
    # Marks usually live on the graded part; fall back to the whole score (offsets
    # are global in both flattened streams, so they share the note beat space).
    marks = list(solo.flatten().getElementsByClass(tempo.MetronomeMark))
    if not marks:
        marks = list(score.flatten().getElementsByClass(tempo.MetronomeMark))

    pairs: list[tuple[float, float]] = []
    for mark in marks:
        bpm = mark.getQuarterBPM()  # beat-unit-corrected; None if no usable number
        if bpm is None:
            bpm = mark.number
        if bpm is None or bpm <= 0:
            continue
        pairs.append((round(float(mark.offset), 6), float(bpm)))
    pairs.sort(key=lambda p: p[0])

    out: list[tuple[float, float]] = []
    for beat, bpm in pairs:
        if not out:
            out.append((0.0, bpm))  # pin the opening tempo to the very start
            continue
        if abs(out[-1][0] - beat) < 1e-6:
            out[-1] = (out[-1][0], bpm)  # a later mark at the same beat wins
        elif abs(out[-1][1] - bpm) < 1e-6:
            continue  # same tempo continuing — no change point
        else:
            out.append((beat, bpm))
    return tuple(out)


# music21 stamps this placeholder on scores built in-memory with no real title;
# treat it as "no title" so we fall back to a filename-derived name instead.
_PLACEHOLDER_TITLES = {"music21 fragment", "music21fragment", "untitled"}


def get_title(musicxml_path: str) -> str | None:
    """The score's embedded title (``<work-title>`` / movement name), or None.

    Built-in pieces use this for a human-readable name instead of the filename.
    music21's default placeholder titles are ignored (treated as no title).
    """
    path = str(musicxml_path)
    return _title_cached(path, _mtime(path))


@_path_memo(maxsize=64)
def _title_cached(musicxml_path: str, file_mtime: float) -> str | None:
    with _M21_LOCK:
        score = _parsed(musicxml_path, file_mtime)
        md = score.metadata
        if md is None:
            return None
        title = (md.title or md.movementName or "").strip()
    if not title or title.lower() in _PLACEHOLDER_TITLES:
        return None
    return title


def get_meter(musicxml_path: str) -> tuple[float, float]:
    """Return ``(beats_per_measure, pickup_beats)`` in quarter-note units.

    ``beats_per_measure`` is the bar length from the first time signature (4.0 for
    4/4, 3.0 for 3/4 or 6/8, …), defaulting to 4.0. ``pickup_beats`` is the length
    of any anacrusis — i.e. the beat offset of the FIRST downbeat — so a metronome
    can accent each bar's beat one even when the piece starts on an upbeat. Both are
    measured in quarter notes, matching ``ExpectedNote.beat_start``.
    """
    path = str(musicxml_path)
    return _meter_cached(path, _mtime(path))


@_path_memo(maxsize=64)
def _meter_cached(musicxml_path: str, file_mtime: float) -> tuple[float, float]:
    with _M21_LOCK:
        return _get_meter_uncached(musicxml_path, file_mtime)


def _get_meter_uncached(musicxml_path: str, file_mtime: float) -> tuple[float, float]:
    score = _parsed(musicxml_path, file_mtime)
    ts = score.recurse().getElementsByClass(meter.TimeSignature).first()
    beats_per_measure = float(ts.barDuration.quarterLength) if ts is not None else 4.0

    pickup = 0.0
    m1 = score.recurse().getElementsByClass(stream.Measure).first()
    if m1 is not None:
        pad = float(getattr(m1, "paddingLeft", 0.0) or 0.0)
        dur = float(m1.duration.quarterLength)
        number = getattr(m1, "number", None)
        if pad > 0:
            # music21 pads a pickup bar's missing front beats; the first downbeat
            # sits at the bar length minus that padding (== the pickup's content).
            pickup = max(0.0, beats_per_measure - pad)
        elif dur + 1e-6 < beats_per_measure and number in (0, None):
            # Short, unnumbered/implicit first bar with no padding flag: treat its
            # whole content as the pickup.
            pickup = dur
    return beats_per_measure, pickup


def get_repeat_segments(musicxml_path: str) -> list[list[float]]:
    """The performance order as ``[start_beat, end_beat]`` spans (quarter-note units).

    Honors repeat barlines and 1st/2nd endings: play each span in order, at the
    NOTATION beats it lists, to perform the piece with its repeats. The spans share
    ``ExpectedNote.beat_start``'s beat space, so a client can expand them against the
    flat note list and send the playback cursor back to the right bar on a repeat.

    Returns ``[]`` when the piece has no repeats (play the notes straight through) —
    and on any parse/expansion failure, since malformed repeat structures are common
    in the wild and a silent fallback to linear playback is the safe behavior.
    """
    path = str(musicxml_path)
    return [list(span) for span in _repeat_segments_cached(path, _mtime(path))]


@_path_memo(maxsize=64)
def _repeat_segments_cached(
    musicxml_path: str, file_mtime: float
) -> tuple[tuple[float, float], ...]:
    with _M21_LOCK:
        try:
            return _get_repeat_segments_uncached(musicxml_path, file_mtime)
        except Exception:
            return ()


def _origin_number(m) -> int | None:
    """A played measure's ORIGINAL (pre-expansion) printed number.

    ``expandRepeats()`` renumbers the performance sequentially — a repeated bar 2
    can come back as bar 6 — so the copy's own ``number`` no longer points at the
    measure it was cloned from. But each copy keeps a derivation link to its
    source; follow it to the root to recover the original number (and thus the
    original beat range). Fall back to the printed number when no derivation is
    recorded. Without this, navigation repeats (D.C. / D.S. al Fine/Coda) whose
    expansion renumbers were dropped entirely and the piece played straight
    through, ignoring the repeat.
    """
    root = None
    cur = getattr(m.derivation, "origin", None)
    while cur is not None:
        root = cur
        cur = getattr(getattr(cur, "derivation", None), "origin", None)
    src = root if root is not None else m
    return int(src.number) if src.number is not None else None


def _is_repeat(b, direction: str) -> bool:
    """True when barline ``b`` is a repeat sign opening/closing in ``direction``
    ("start" = forward ``|:``, "end" = backward ``:|``)."""
    return isinstance(b, bar.Repeat) and getattr(b, "direction", None) == direction


# Plain barlines that close one repeatable section and open the next: a backward
# repeat with no matching forward repeat repeats back to the most recent of these
# (or the piece start) — never blindly to the top. ``bar.Repeat`` subclasses
# ``bar.Barline``, so repeats are detected first and excluded here.
_SECTION_BARLINE_TYPES = {"double", "final", "heavy", "heavy-light", "heavy-heavy"}


def _balance_backward_repeats(measures: list) -> None:
    """Give every *lone* backward repeat (``:|`` with no preceding ``|:`` in its
    section) a synthetic forward repeat at that section's start, in place.

    music21's ``expandRepeats`` sends an unbalanced backward repeat back to the
    very beginning of the *piece* — wrong for the common folk/AABB layout where
    each strain ends with a bare ``:|`` (and sections are split by plain double
    bars). That makes the player replay whole earlier sections and treat a
    section's double bar as if it triggered a repeat. Anchoring the repeat to the
    section start instead makes ``A:| B:|`` perform as ``A A B B``. Well-formed
    repeats, 1st/2nd endings, and D.C./D.S. already balance themselves and are
    left untouched.
    """
    section_start = 0  # index of the measure that opens the current section
    has_forward = False  # a forward repeat seen since the last section boundary
    for i, m in enumerate(measures):
        if _is_repeat(m.leftBarline, "start"):
            section_start = i
            has_forward = True
        right = m.rightBarline
        if _is_repeat(right, "end"):
            if not has_forward:
                measures[section_start].leftBarline = bar.Repeat(direction="start")
            section_start = i + 1  # the next section opens after the repeat
            has_forward = False
        elif isinstance(right, bar.Barline) and right.type in _SECTION_BARLINE_TYPES:
            section_start = i + 1  # a plain double/final bar also splits sections
            has_forward = False


def _get_repeat_segments_uncached(
    musicxml_path: str, file_mtime: float
) -> tuple[tuple[float, float], ...]:
    score = _parsed(musicxml_path, file_mtime)
    # Copy before touching barlines — the parsed score is cached and shared with
    # note/tempo/meter parsing, which must not see our synthetic repeat signs.
    solo = copy.deepcopy(_select_solo_part(score))
    measures = list(solo.recurse().getElementsByClass(stream.Measure))
    if len(measures) < 2:
        return ()
    _balance_backward_repeats(measures)

    # Each original measure's [start, end) in the soloist's flat beat space (the
    # same offsets parse_score gives notes). Ends come from the next bar's start so
    # pickups / odd bars need no special-casing; first occurrence wins if a number
    # repeats. Keyed by printed number, which the expansion's derivation links map
    # back to (see _origin_number).
    starts = [float(m.getOffsetInHierarchy(solo)) for m in measures]
    ranges: dict[int, tuple[float, float]] = {}
    for i, m in enumerate(measures):
        s = starts[i]
        e = starts[i + 1] if i + 1 < len(measures) else s + float(m.duration.quarterLength)
        num = int(m.number) if m.number is not None else i + 1
        ranges.setdefault(num, (s, e))

    expanded = solo.expandRepeats()
    exp_measures = list(expanded.recurse().getElementsByClass(stream.Measure))
    # No repeats: the expansion is the same length as written — play straight through.
    if len(exp_measures) <= len(measures):
        return ()

    # Map the played measure order back to original beat ranges, coalescing bars
    # that run contiguously into one span (so a plain run is a single segment).
    segments: list[list[float]] = []
    for m in exp_measures:
        num = _origin_number(m)
        rng = ranges.get(num) if num is not None else None
        if rng is None:
            continue
        s, e = rng
        if segments and abs(segments[-1][1] - s) < 1e-6:
            segments[-1][1] = e
        else:
            segments.append([s, e])

    _trim_anacrusis_on_repeat(segments, musicxml_path, file_mtime)
    return tuple((s, e) for s, e in segments)


def _trim_anacrusis_on_repeat(
    segments: list[list[float]], musicxml_path: str, file_mtime: float
) -> None:
    """Drop the replayed pickup from a repeat that returns to the top of the piece, in
    place — but only when doing so is metrically correct.

    music21's ``expandRepeats`` sends a repeat back to the PHYSICAL top of the piece:
    offset 0, i.e. the anacrusis (pickup) note. When the bar just before the repeat is
    INCOMPLETE, that is exactly right — it plus the pickup make one full bar straddling
    the repeat (the standard way an upbeat is engraved with a repeat), and the pickup
    must sound again. But when that bar is already FULL, replaying the pickup wedges an
    extra beat into the seam: a piece that opens on an upbeat hiccups on every repeat,
    playing the pickup's beat one time too many. Common in library/uploaded scores whose
    final bar wasn't shortened to match the anacrusis.

    We tell the two apart by the downbeat phase — real downbeats sit at ``pickup + k*bar``
    — of the beat the previous pass ended on. On a downbeat, the last bar was full, so the
    returning pass is re-pointed from the top (0) to the first downbeat (``pickup``); off a
    downbeat, the final bar was partial and the pickup is left to complete it. Per pass, so
    a multi-repeat piece is fixed at every seam; a pickup-free piece is never touched.
    """
    bar_len, pickup = _get_meter_uncached(musicxml_path, file_mtime)
    if pickup <= 1e-6 or bar_len <= 1e-6:
        return
    for i in range(1, len(segments)):
        start, end = segments[i]
        if abs(start) > 1e-6:  # this pass doesn't return to the top — no pickup to shed
            continue
        phase = (segments[i - 1][1] - pickup) % bar_len
        on_downbeat = phase < 1e-6 or bar_len - phase < 1e-6
        if on_downbeat and end - pickup > 1e-6:
            segments[i][0] = pickup


if __name__ == "__main__":
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else "scores/twinkle.musicxml"
    bpm = get_tempo_bpm(path)
    notes = parse_score(path)
    print(f"Tempo: {bpm} BPM")
    print(f"Parsed {len(notes)} elements:\n")
    for n in notes:
        if n.is_rest:
            print(f"  [{n.index:2}] REST            beat {n.beat_start:5.2f}  dur {n.duration_beats}")
        else:
            print(
                f"  [{n.index:2}] {n.pitch_name:4} {n.target_hz:8.2f} Hz  "
                f"beat {n.beat_start:5.2f}  dur {n.duration_beats}"
            )


_SCORE_MEMOS = (
    _parsed,
    _list_parts_cached,
    _parse_score_cached,
    _tempo_cached,
    _tempo_map_cached,
    _title_cached,
    _meter_cached,
    _repeat_segments_cached,
)


def forget_parsed_score(path) -> None:
    """Drop ONE score's memos (a music21 Score is tens of MB of Python objects).

    Same reasoning as audio_pipeline.clear_decoded_audio_cache: the caches exist so one
    request's stages share a single parse, and they pay off for LIBRARY/built-in scores,
    which are requested again. An UPLOADED score lands at a unique tempfile path that will
    never be asked for again — but the parse stayed pinned in `_parsed` (maxsize=24) long
    after the temp file was deleted. Call this with the temp path after serving it.

    Only that path. Evicting the whole memo instead (clear_parsed_score_cache) sent every
    warm library score back through converter.parse the next time a class asked for it —
    one re-parse plus a lock convoy of twenty-nine, on every upload during the lesson.
    """
    path = str(path)
    for fn in _SCORE_MEMOS:
        fn.forget(path)


def clear_parsed_score_cache() -> None:
    """Free EVERY parsed-score memo. A test hook; a request that served one uploaded
    score wants forget_parsed_score(path), which leaves the warm library alone."""
    for fn in _SCORE_MEMOS:
        fn.cache_clear()
