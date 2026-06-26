"""Movement splitter validated against bundled Bach solo-violin works.

Each ``bwvNNNN.mxl`` fixture is a whole multi-movement work in one file; the
``bwvNNNN_movK.mxl`` siblings are the same data already split, so they are the
ground truth for both the movement *count* and the per-movement *name*. Fixtures
are public-domain scores from the Bach Violin Dataset (see testdata/movements).
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.library.movements import detect_movements, split_movements
from app.library.mxl import read_mxl

FIXTURES = Path(__file__).resolve().parent.parent / "testdata" / "movements"

# (work stem, expected movement names) — names from the per-movement files' metadata.
WORKS = [
    ("bwv1001", ["Adagio", "Fuga", "Siciliana", "Presto"]),
    ("bwv1004", ["Allemanda", "Corrente", "Sarabanda", "Giga", "Ciaccona"]),
    ("bwv1006", ["Preludio", "Loure", "Gavotte en Rondeau", "Menuet I", "Menuet II", "Bourrée", "Gigue"]),
]


def _has_fixtures() -> bool:
    return FIXTURES.exists() and any(FIXTURES.glob("bwv*.mxl"))


pytestmark = pytest.mark.skipif(not _has_fixtures(), reason="movement fixtures not downloaded")


@pytest.mark.parametrize("stem,expected", WORKS, ids=[w[0] for w in WORKS])
def test_movement_count(stem, expected):
    from music21 import converter

    score = converter.parse(read_mxl(FIXTURES / f"{stem}.mxl"), format="musicxml")
    movements = detect_movements(score)
    assert len(movements) == len(expected), [m.name for m in movements]


@pytest.mark.parametrize("stem,expected", WORKS, ids=[w[0] for w in WORKS])
def test_movement_names(stem, expected):
    from music21 import converter

    score = converter.parse(read_mxl(FIXTURES / f"{stem}.mxl"), format="musicxml")
    names = [m.name.strip() for m in detect_movements(score)]
    # First token of each recovered name should match the ground-truth dance/tempo.
    for got, want in zip(names, expected):
        assert got.split()[0].lower().startswith(want.split()[0].lower()[:4]), (got, want)


def test_split_emits_standalone_movements_that_reparse():
    """Each emitted movement must be valid MusicXML and roughly the right size."""
    from music21 import converter

    text = read_mxl(FIXTURES / "bwv1004.mxl")
    movements = split_movements(text, emit_xml=True)
    assert len(movements) == 5
    for mv in movements:
        assert mv.musicxml and "<score-partwise" in mv.musicxml
        sub = converter.parse(mv.musicxml, format="musicxml")
        # movement-title round-trips
        assert sub.metadata.movementName.strip().startswith(mv.name.split()[0])
        # has actual measures
        part = sub.parts[0]
        assert len(part.getElementsByClass("Measure")) >= 8


def test_single_movement_not_split():
    """A lone movement file reports exactly one section, returned unsplit."""
    text = read_mxl(FIXTURES / "bwv1004_mov1.mxl")
    movements = split_movements(text, emit_xml=False)
    assert len(movements) == 1
