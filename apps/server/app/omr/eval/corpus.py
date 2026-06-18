"""Synthetic OMR ground-truth corpus (Phase 1 measurement).

The accuracy loop needs *many* scores whose correct MusicXML is known exactly,
spanning the cases that actually break OMR. Real engravings (IMSLP) are the gold
standard but come without machine-readable ground truth; here we generate scores
*from* MusicXML so the truth is the input — render to an image, run OMR, and the
note-level accuracy is measurable against the very notes we started from.

Each ``CorpusSample`` is a music21 score plus a category label so the benchmark
can report accuracy *per difficulty class* — a model can ace plain scales and
still mangle double stops, and an aggregate number would hide that.

Categories (the ones the user called out + the classic OMR failure modes):

  scale         stepwise diatonic runs, various keys                  (easy)
  arpeggio      triadic leaps                                         (easy)
  fast          sixteenth-note runs ("the fast ones")                (medium)
  double_stops  two-note chords — thirds/sixths/octaves              (hard)
  accidentals   chromatic notes off the key signature                (hard)
  dotted        dotted/syncopated rhythms                            (medium)
  meters        3/4, 6/8, 2/2, 5/8, 3/8                              (medium)
  keys          many-sharp / many-flat signatures                    (medium)
  ledger        high register, ledger lines                          (hard)
  mixed         everything at once — etude-like                      (hard)

Generation is seeded, so the corpus is reproducible: the same ``seed`` always
yields byte-identical scores, which keeps accuracy numbers comparable run to run.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from pathlib import Path

from music21 import chord, clef, key, meter, note, stream

# One note/rest event: (pitches, quarterLength). ``pitches`` is a tuple of MIDI
# numbers — length 1 is a single note, length >= 2 a chord (double stop) — or
# None for a rest.
Event = tuple[tuple[int, ...] | None, float]

# Rhythm is packed on a sixteenth-note grid (1 unit = 0.25 ql) so durations are
# always exactly notatable and measures sum perfectly — the ground truth must
# never trip the validators.
_UNIT_QL = 0.25
# Common note values, in grid units, with a generation weight (bigger = more
# frequent). Dotted values included for the dotted/mixed categories.
_WHOLE, _HALF, _QUARTER, _EIGHTH, _SIXTEENTH = 16, 8, 4, 2, 1
_DOT_HALF, _DOT_QUARTER, _DOT_EIGHTH = 12, 6, 3

# Major-scale semitone offsets from the tonic.
_MAJOR_STEPS = (0, 2, 4, 5, 7, 9, 11)

CATEGORIES = (
    "scale",
    "arpeggio",
    "fast",
    "double_stops",
    "accidentals",
    "dotted",
    "meters",
    "keys",
    "ledger",
    "mixed",
)

_DIFFICULTY = {
    "scale": "easy", "arpeggio": "easy",
    "fast": "medium", "dotted": "medium", "meters": "medium", "keys": "medium",
    "double_stops": "hard", "accidentals": "hard", "ledger": "hard", "mixed": "hard",
}


@dataclass
class CorpusSample:
    """One generated score with its category label and a stable id."""

    id: str
    category: str
    difficulty: str
    score: stream.Score
    title: str = ""
    _xml: str | None = field(default=None, repr=False)

    def musicxml(self) -> str:
        """Canonical MusicXML for this sample (cached).

        ``makeNotation=False`` mirrors ``omr.musicxml.normalize`` so the ground
        truth is written exactly as generated — no auto-padding that would paper
        over a deliberately-shaped measure.
        """
        if self._xml is None:
            fp = self.score.write("musicxml", makeNotation=False)
            self._xml = Path(fp).read_text(encoding="utf-8")
            Path(fp).unlink(missing_ok=True)
        return self._xml


def _tonic_pc(sharps: int) -> int:
    """Major-key tonic pitch class for a signature of ``sharps`` (negative=flats)."""
    return (sharps * 7) % 12


def _scale_midis(sharps: int, lo: int, hi: int) -> list[int]:
    """Every diatonic MIDI pitch of the major key in ``[lo, hi]``, ascending."""
    diatonic = {(_tonic_pc(sharps) + s) % 12 for s in _MAJOR_STEPS}
    return [m for m in range(lo, hi + 1) if m % 12 in diatonic]


def _pack_durations(capacity_u: int, palette_u: list[tuple[int, int]], rng: random.Random) -> list[int]:
    """Pack note-value units summing exactly to ``capacity_u``.

    ``palette_u`` is (units, weight) pairs. Greedy with weighted choice among the
    values that still fit; a unit value (1) is implicitly always available so the
    remainder is always fillable. Returns a list of unit-durations.
    """
    out: list[int] = []
    remaining = capacity_u
    while remaining > 0:
        choices = [(u, w) for (u, w) in palette_u if u <= remaining]
        if not choices:
            out.append(remaining)  # only a sub-grid sliver could cause this; flush it
            break
        total = sum(w for _, w in choices)
        r = rng.uniform(0, total)
        acc = 0.0
        pick = choices[-1][0]
        for u, w in choices:
            acc += w
            if r <= acc:
                pick = u
                break
        out.append(pick)
        remaining -= pick
    return out


class _Walker:
    """Walks a scale list with bounded random intervals, reflecting at the edges."""

    def __init__(self, scale: list[int], rng: random.Random, start: int | None = None) -> None:
        self._scale = scale
        self._rng = rng
        self._i = start if start is not None else rng.randrange(len(scale))

    def step(self, max_interval: int) -> int:
        delta = self._rng.randint(-max_interval, max_interval)
        self._i += delta
        if self._i < 0:
            self._i = -self._i
        if self._i >= len(self._scale):
            self._i = 2 * (len(self._scale) - 1) - self._i
        self._i = max(0, min(len(self._scale) - 1, self._i))
        return self._scale[self._i]

    @property
    def midi(self) -> int:
        return self._scale[self._i]


def _harmonize(melody: int, scale: list[int], rng: random.Random) -> tuple[int, ...]:
    """Add a lower diatonic partner (third/sixth/octave) to make a double stop."""
    if melody not in scale:
        return (melody,)
    i = scale.index(melody)
    # diatonic third (2 scale steps) or sixth (5) below, or a perfect octave.
    drop = rng.choice([2, 2, 5, 7])  # 7 scale steps == octave in a 7-note scale
    j = i - drop
    if j < 0:
        return (melody,)
    return (scale[j], melody)


def _build_score(events_per_measure: list[list[Event]], ts: str, sharps: int) -> stream.Score:
    """Assemble measures of events into a single-part treble score."""
    score = stream.Score()
    part = stream.Part()
    part.partName = "Violin"
    for i, events in enumerate(events_per_measure):
        m = stream.Measure(number=i + 1)
        if i == 0:
            m.append(clef.TrebleClef())
            m.append(key.KeySignature(sharps))
            m.append(meter.TimeSignature(ts))
        for pitches, ql in events:
            if pitches is None:
                m.append(note.Rest(quarterLength=ql))
            elif len(pitches) == 1:
                n = note.Note()
                n.pitch.midi = pitches[0]
                n.quarterLength = ql
                m.append(n)
            else:
                c = chord.Chord(list(pitches))
                c.quarterLength = ql
                m.append(c)
        part.append(m)
    score.append(part)
    score.metadata = None
    return score


# Per-category generation knobs: rhythm palette (units, weight), pitch range,
# melodic interval reach, time-signature pool, key-signature pool.
_LO, _HI = 62, 88  # D4 .. E6 — comfortably on/around the treble staff


def _spec(category: str, rng: random.Random) -> tuple[list[list[Event]], str, int]:
    n_measures = rng.randint(2, 4)

    if category == "meters":
        ts = rng.choice(["3/4", "6/8", "2/2", "5/8", "3/8"])
    elif category in ("fast",):
        ts = rng.choice(["4/4", "2/4"])
    else:
        ts = rng.choice(["4/4", "3/4", "4/4"])

    if category == "keys":
        sharps = rng.choice([-6, -5, -4, 4, 5, 6])
    elif category == "accidentals":
        sharps = rng.choice([-2, -1, 0, 1, 2])
    else:
        sharps = rng.choice([-3, -2, -1, 0, 0, 1, 2, 3])

    if category == "ledger":
        lo, hi = 79, 100  # G5 .. E7, lots of ledger lines
    elif category == "double_stops":
        lo, hi = 55, 84
    else:
        lo, hi = _LO, _HI
    scale = _scale_midis(sharps, lo, hi)
    if len(scale) < 4:
        scale = _scale_midis(0, _LO, _HI)

    palette = {
        "scale": [(_QUARTER, 5), (_EIGHTH, 4), (_HALF, 1)],
        "arpeggio": [(_QUARTER, 5), (_EIGHTH, 3), (_HALF, 2)],
        "fast": [(_SIXTEENTH, 6), (_EIGHTH, 3), (_QUARTER, 1)],
        "double_stops": [(_QUARTER, 5), (_HALF, 3), (_EIGHTH, 2)],
        "accidentals": [(_EIGHTH, 5), (_QUARTER, 4), (_SIXTEENTH, 2)],
        "dotted": [(_DOT_QUARTER, 4), (_EIGHTH, 4), (_DOT_EIGHTH, 3), (_SIXTEENTH, 2), (_QUARTER, 2)],
        "meters": [(_EIGHTH, 5), (_QUARTER, 4), (_DOT_QUARTER, 2)],
        "keys": [(_QUARTER, 5), (_EIGHTH, 4), (_HALF, 1)],
        "ledger": [(_QUARTER, 5), (_EIGHTH, 3), (_HALF, 2)],
        "mixed": [(_EIGHTH, 5), (_QUARTER, 4), (_SIXTEENTH, 3), (_DOT_QUARTER, 2), (_HALF, 1)],
    }[category]

    reach = {
        "scale": 1, "arpeggio": 2, "fast": 1, "double_stops": 2, "accidentals": 1,
        "dotted": 2, "meters": 2, "keys": 1, "ledger": 2, "mixed": 3,
    }[category]

    beats, beat_unit = (int(x) for x in ts.split("/"))
    capacity_u = beats * (16 // beat_unit)

    walker = _Walker(scale, rng)
    measures: list[list[Event]] = []
    for _ in range(n_measures):
        events: list[Event] = []
        for u in _pack_durations(capacity_u, palette, rng):
            ql = u * _UNIT_QL
            # occasional rest (not for fast runs, which should stay busy)
            if category != "fast" and rng.random() < 0.06:
                events.append((None, ql))
                continue
            midi = walker.step(reach)
            if category == "accidentals" and rng.random() < 0.4:
                midi = max(lo, min(hi, midi + rng.choice([-1, 1])))  # chromatic neighbor
            if category == "double_stops" and rng.random() < 0.7:
                events.append((_harmonize(midi, scale, rng), ql))
            elif category == "mixed" and rng.random() < 0.2:
                events.append((_harmonize(midi, scale, rng), ql))
            else:
                events.append(((midi,), ql))
        measures.append(events)
    return measures, ts, sharps


def generate_corpus(per_category: int = 3, seed: int = 1, categories: tuple[str, ...] = CATEGORIES) -> list[CorpusSample]:
    """Generate ``per_category`` scores for each category. Deterministic in ``seed``."""
    samples: list[CorpusSample] = []
    for category in categories:
        for idx in range(per_category):
            rng = random.Random(f"{seed}:{category}:{idx}")
            measures, ts, sharps = _spec(category, rng)
            score = _build_score(measures, ts, sharps)
            sid = f"{category}_{idx:02d}"
            samples.append(
                CorpusSample(
                    id=sid,
                    category=category,
                    difficulty=_DIFFICULTY[category],
                    score=score,
                    title=f"{category} #{idx} ({ts}, {sharps:+d})",
                )
            )
    return samples


def write_corpus(out_dir: str | Path, samples: list[CorpusSample]) -> Path:
    """Materialize ground-truth ``<id>.musicxml`` files + a ``manifest.json``."""
    import json

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    manifest = []
    for s in samples:
        (out / f"{s.id}.musicxml").write_text(s.musicxml(), encoding="utf-8")
        manifest.append(
            {"id": s.id, "category": s.category, "difficulty": s.difficulty, "title": s.title}
        )
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return out
