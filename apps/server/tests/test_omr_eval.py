"""Tests for the OMR accuracy loop (corpus + render + benchmark) and the chord
support that lets a double stop be transcribed and scored honestly.

The benchmark is driven by deterministic mock engines (no oemer / no network),
so these run anywhere: a "perfect" engine must score 100%, and an engine that
drops the lower note of every double stop must be *penalized* — proving the
chord-aware metric doesn't give a half-read chord a free pass.
"""

from pathlib import Path

import pytest

from app.omr.accuracy import compare_musicxml
from app.omr.engines import OmrResult
from app.omr.eval.benchmark import _samples_to_items, run_benchmark
from app.omr.eval.corpus import CATEGORIES, generate_corpus
from app.omr.eval.render import render_available, render_png
from app.omr.musicxml import extract_notes, load_score, normalize
from app.omr.validators import validate
from app.omr.vision import build_musicxml


# --- corpus -----------------------------------------------------------------

def test_corpus_is_deterministic_and_covers_every_category():
    a = generate_corpus(per_category=2, seed=5)
    b = generate_corpus(per_category=2, seed=5)
    assert [s.id for s in a] == [s.id for s in b]
    assert {s.category for s in a} == set(CATEGORIES)
    # Same seed => same notes (what accuracy depends on; XML metadata may vary).
    def notes(s):
        return [(e.onset_ql, e.pitches, e.duration_ql) for e in extract_notes(load_score(s.musicxml()))]
    assert [notes(s) for s in a] == [notes(s) for s in b]


def test_ground_truth_is_musically_clean():
    # The truth must never trip the validators, or accuracy numbers are meaningless.
    for s in generate_corpus(per_category=3, seed=1):
        issues = validate(load_score(s.musicxml()), instrument="violin")
        errors = [i for i in issues if i.severity == "error"]
        assert not errors, f"{s.id} ground truth flagged: {errors}"


def test_double_stops_category_actually_has_chords():
    samples = [s for s in generate_corpus(per_category=4, seed=1) if s.category == "double_stops"]
    chord_events = 0
    for s in samples:
        for ev in extract_notes(load_score(s.musicxml())):
            if len(ev.pitches) >= 2:
                chord_events += 1
    assert chord_events > 0, "double_stops samples must contain real two-note events"


# --- render -----------------------------------------------------------------

@pytest.mark.skipif(not render_available(), reason="needs verovio + resvg_py (requirements-eval.txt)")
def test_render_produces_a_real_png(tmp_path):
    sample = generate_corpus(per_category=1, seed=1, categories=("scale",))[0]
    out = render_png(sample.musicxml(), tmp_path / "s.png")
    assert out.exists() and out.stat().st_size > 2000
    assert out.read_bytes().startswith(b"\x89PNG")


# --- benchmark plumbing (deterministic mock engines) ------------------------

class _LookupEngine:
    """Returns a canned MusicXML keyed by the rendered image's filename stem."""

    name = "lookup"

    def __init__(self, by_stem: dict[str, str]) -> None:
        self._by = by_stem

    def available(self) -> bool:
        return True

    def run(self, image_path, on_progress=None) -> OmrResult:
        return OmrResult(musicxml=self._by[Path(image_path).stem], engine=self.name)


def _strip_lower_chord_note(xml: str) -> str:
    from music21 import chord as m21chord
    from music21 import note as m21note

    sc = load_score(xml)
    for c in list(sc.recurse().getElementsByClass(m21chord.Chord)):
        top = max(c.pitches, key=lambda p: p.midi)
        n = m21note.Note()
        n.pitch = top
        n.quarterLength = c.quarterLength
        c.activeSite.replace(c, n)
    return normalize(sc)


@pytest.mark.skipif(not render_available(), reason="needs verovio + resvg_py")
def test_benchmark_perfect_engine_scores_100():
    samples = generate_corpus(per_category=1, seed=3)
    items = _samples_to_items(samples)
    engine = _LookupEngine({s.id: s.musicxml() for s in samples})
    report = run_benchmark(items, engine, pipeline=False)
    o = report.overall()
    assert o["errored"] == 0 and o["scored"] == len(items)
    assert o["note_accuracy"] == 1.0
    assert o["perfect"] == len(items)


@pytest.mark.skipif(not render_available(), reason="needs verovio + resvg_py")
def test_benchmark_penalizes_half_read_double_stops():
    samples = [s for s in generate_corpus(per_category=3, seed=3) if s.category == "double_stops"]
    items = _samples_to_items(samples)
    engine = _LookupEngine({s.id: _strip_lower_chord_note(s.musicxml()) for s in samples})
    report = run_benchmark(items, engine, pipeline=False)
    cat = report.by_category()["double_stops"]
    assert cat["missed"] > 0          # the dropped lower notes are counted as missed
    assert cat["note_accuracy"] < 1.0  # NOT a free pass for getting the top note


# --- chord round-trips through the engine builders --------------------------

def test_vision_builds_double_stops_from_pitches():
    transcription = {
        "time_signature": "4/4", "key_sharps": 0, "has_pickup": False, "confidence": 0.9,
        "measures": [{"notes": [
            {"pitches": [69, 72], "duration_ql": 2.0},  # A4 + C5 double stop
            {"pitches": [71], "duration_ql": 1.0},      # single note
            {"pitches": [], "duration_ql": 1.0},        # rest
        ]}],
    }
    xml = build_musicxml(transcription)
    events = [e for e in extract_notes(load_score(xml)) if not e.is_rest]
    assert events[0].pitches == (69, 72)               # the double stop survived
    # A perfect read of itself is 100% over all three ground-truth pitches.
    rep = compare_musicxml(xml, xml)
    assert rep.note_accuracy == 1.0 and rep.total_ground_truth == 3


def test_vision_build_back_compat_with_legacy_midi():
    # Old single-`midi` payloads must still build (no schema break for cached data).
    legacy = {
        "time_signature": "4/4", "key_sharps": 0, "has_pickup": False, "confidence": 0.9,
        "measures": [{"notes": [{"midi": 60, "duration_ql": 2.0}, {"midi": None, "duration_ql": 2.0}]}],
    }
    xml = build_musicxml(legacy)
    events = extract_notes(load_score(xml))
    assert [e.midi for e in events if not e.is_rest] == [60]


def test_repair_builds_double_stop_measure():
    from app.omr.repair import _build_measure
    from music21.chord import Chord
    from music21.stream import Measure

    template = Measure(number=1)
    rebuilt = _build_measure(template, [
        {"pitches": [67, 72], "duration_ql": 4.0},  # a sustained double stop fills 4/4
    ])
    chords = list(rebuilt.getElementsByClass(Chord))
    assert len(chords) == 1
    assert sorted(p.midi for p in chords[0].pitches) == [67, 72]
