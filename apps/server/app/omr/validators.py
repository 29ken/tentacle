"""Deterministic music-rule validators (Phase 1, accuracy layer 3).

These are the cheap, certain checks that catch a large share of OMR mistakes
*without* a model: a measure whose durations don't sum to its time signature is
provably wrong, a pitch far outside a violin's range is almost certainly a
mis-read clef/ledger line, an empty interior measure is a dropped bar.

Each check yields ``ValidationIssue``s tagged with a measure number; the
pipeline turns the union of flagged measures into the review-UI highlights, and
later layers (Claude repair, audio cross-check) focus only on those.

Nothing here mutates the score — validators only *observe and flag*.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from music21 import stream

from .musicxml import extract_measures, extract_notes

Severity = Literal["error", "warning"]


@dataclass(frozen=True)
class ValidationIssue:
    measure: int
    rule: str
    severity: Severity
    message: str


# General-purpose instrument pitch ranges in MIDI numbers. Tentacle is
# string-instrument-first; these are the open-string-low to practical-high
# bounds. Used to flag implausible pitches (usually clef/ledger misreads).
INSTRUMENT_RANGES: dict[str, tuple[int, int]] = {
    "violin": (55, 103),   # G3 .. G7
    "viola": (48, 91),     # C3 .. G6
    "cello": (36, 84),     # C2 .. C6
    "bass": (28, 67),      # E1 .. G4
}
DEFAULT_RANGE = (21, 108)  # full piano range — permissive fallback


def check_measure_durations(score: stream.Score) -> list[ValidationIssue]:
    """Each measure's note+rest durations must sum to its bar duration."""
    issues: list[ValidationIssue] = []
    for m in extract_measures(score):
        if m.is_pickup:
            if m.actual_ql > m.expected_ql + 1e-6:
                issues.append(
                    ValidationIssue(
                        m.number,
                        "measure_duration",
                        "error",
                        f"pickup measure overfull: {m.actual_ql} > {m.expected_ql} ql",
                    )
                )
            continue
        if not m.is_complete:
            kind = "underfull" if m.actual_ql < m.expected_ql else "overfull"
            issues.append(
                ValidationIssue(
                    m.number,
                    "measure_duration",
                    "error",
                    f"measure {kind}: {m.actual_ql} ql vs expected {m.expected_ql} ql",
                )
            )
    return issues


def check_empty_interior_measures(score: stream.Score) -> list[ValidationIssue]:
    """An interior measure with zero events is almost always a dropped bar."""
    measures = extract_measures(score)
    notes = extract_notes(score)
    per_measure: dict[int, int] = {}
    for n in notes:
        per_measure[n.measure] = per_measure.get(n.measure, 0) + 1
    issues: list[ValidationIssue] = []
    for i, m in enumerate(measures):
        is_last = i == len(measures) - 1
        if per_measure.get(m.number, 0) == 0 and not is_last and not m.is_pickup:
            issues.append(
                ValidationIssue(
                    m.number, "empty_measure", "error", "interior measure has no notes/rests"
                )
            )
    return issues


def check_pitch_range(
    score: stream.Score, instrument: str | None = None
) -> list[ValidationIssue]:
    """Flag notes outside a plausible range for the instrument."""
    low, high = INSTRUMENT_RANGES.get((instrument or "").lower(), DEFAULT_RANGE)
    issues: list[ValidationIssue] = []
    for n in extract_notes(score):
        if n.midi is None:
            continue
        if n.midi < low or n.midi > high:
            issues.append(
                ValidationIssue(
                    n.measure,
                    "pitch_range",
                    "warning",
                    f"pitch MIDI {n.midi} outside {instrument or 'default'} range [{low},{high}]",
                )
            )
    return issues


def validate(score: stream.Score, instrument: str | None = None) -> list[ValidationIssue]:
    """Run all deterministic checks and return the combined issue list."""
    issues: list[ValidationIssue] = []
    issues += check_measure_durations(score)
    issues += check_empty_interior_measures(score)
    issues += check_pitch_range(score, instrument)
    issues.sort(key=lambda i: (i.measure, i.rule))
    return issues


def flagged_measures(issues: list[ValidationIssue]) -> list[int]:
    """Sorted, de-duplicated measure numbers that have at least one issue."""
    return sorted({i.measure for i in issues})
