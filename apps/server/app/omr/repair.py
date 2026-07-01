"""Claude targeted repair (Phase 1, accuracy layer 4).

The engines + ensemble + validators catch *structural* errors (a measure that
doesn't add up, a dropped bar). What's left is the genuinely ambiguous stuff: a
smudged accidental, a misread rhythm that still sums correctly, a ledger-line
pitch the CNN guessed. That's exactly where an LLM's musical-plausibility prior
beats pixel transcription — and exactly why Claude is an *assist*, never the
engine (docs/ARCHITECTURE.md): it only ever sees the handful of measures the validators
already flagged, never the whole score.

Hard safety rule: a Claude rewrite is applied **only if it strictly lowers the
measure's rule-violation weight**. Claude can fix a flagged measure or leave it
unchanged — it can never make a measure worse, because a non-improving rewrite
is discarded. So in the worst case (a hallucinated "fix") the output equals the
pre-repair score.

Cost/scope: one request per flagged measure, each carrying only that measure +
its neighbours for context — not the page. Model defaults to ``claude-opus-4-8``
(accuracy-first; override via TENTACLE_OMR_REPAIR_MODEL). Needs ANTHROPIC_API_KEY;
when absent the layer is a no-op and the pipeline proceeds to human review.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field

from music21 import clef, key, meter
from music21.chord import Chord
from music21.note import Note, Rest
from music21.stream import Measure

from .musicxml import _first_part, load_score, normalize
from .reconcile import _issue_weight_by_measure
from .validators import INSTRUMENT_RANGES, validate

log = logging.getLogger("tentacle.omr")

DEFAULT_REPAIR_MODEL = os.environ.get("TENTACLE_OMR_REPAIR_MODEL", "claude-opus-4-8")

# JSON schema Claude's structured output must satisfy: the corrected measure as a
# flat note list. Each note is a list of MIDI ``pitches`` (one = single note, two+
# = a double stop/chord, empty = a rest); durations are in quarterLengths.
_REPAIR_SCHEMA = {
    "type": "object",
    "properties": {
        "notes": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "pitches": {"type": "array", "items": {"type": "integer"}},
                    "duration_ql": {"type": "number"},
                },
                "required": ["pitches", "duration_ql"],
                "additionalProperties": False,
            },
        },
        "confidence": {"type": "number"},
        "reasoning": {"type": "string"},
    },
    "required": ["notes", "confidence", "reasoning"],
    "additionalProperties": False,
}

_SYSTEM = (
    "You are an expert music engraver correcting a single measure of an optical "
    "music recognition (OMR) transcription of single-staff string-instrument music "
    "(which may include double stops). You are given the measure's musical context "
    "and the specific problem detected. Return the corrected measure as a flat list "
    "of events: each event's `pitches` (a list of MIDI numbers — one for a single "
    "note, two or more low-to-high for a double stop/chord, empty for a rest) and its "
    "`duration_ql` in quarterLengths (quarter=1.0, eighth=0.5, half=2.0, "
    "dotted-quarter=1.5). The durations MUST sum to the measure's beat capacity. "
    "Prefer the smallest change that fixes the problem; keep pitches you have no "
    "reason to doubt. Do not transpose or reinterpret the whole measure."
)


@dataclass
class RepairReport:
    attempted: list[int] = field(default_factory=list)
    repaired: list[int] = field(default_factory=list)
    skipped: list[int] = field(default_factory=list)  # tried but didn't improve
    warnings: list[str] = field(default_factory=list)


def _anthropic_available() -> bool:
    import importlib.util

    return importlib.util.find_spec("anthropic") is not None


def _measure_notes_text(m: Measure) -> str:
    """Human-readable dump of a measure's current notes for the prompt."""
    parts: list[str] = []
    for el in m.notesAndRests:
        if isinstance(el, Rest):
            parts.append(f"rest({el.duration.quarterLength}ql)")
        elif isinstance(el, Chord):
            names = "+".join(p.nameWithOctave for p in el.pitches)
            parts.append(f"{names}({el.duration.quarterLength}ql)")
        elif isinstance(el, Note):
            parts.append(f"{el.nameWithOctave}=midi{el.pitch.midi}({el.duration.quarterLength}ql)")
    return ", ".join(parts) or "(empty)"


def _note_pitches(n: dict) -> list[int]:
    """MIDI pitches of one corrected event: new ``pitches`` list, or legacy ``midi``."""
    if n.get("pitches") is not None and "pitches" in n:
        return [int(p) for p in n["pitches"]]
    midi = n.get("midi")
    return [] if midi is None else [int(midi)]


def _build_measure(template: Measure, notes: list[dict]) -> Measure:
    """Construct a replacement measure from Claude's note list.

    Carries the template's leading clef/key/time signatures so the spliced
    measure stays consistent with the rest of the part. Single pitch => Note,
    two or more => Chord (double stop), none => Rest.
    """
    new = Measure(number=template.number)
    # Re-add fresh clef/key/time signature objects from the template's start.
    for el in template:
        if isinstance(el, meter.TimeSignature):
            new.append(meter.TimeSignature(el.ratioString))
        elif isinstance(el, key.KeySignature):
            new.append(key.KeySignature(el.sharps))
        elif isinstance(el, clef.Clef):
            new.append(el.__class__())
    for n in notes:
        dur = float(n.get("duration_ql", 0) or 0)
        if dur <= 0:
            continue
        pitches = _note_pitches(n)
        if not pitches:
            new.append(Rest(quarterLength=dur))
        elif len(pitches) == 1:
            note = Note()
            note.pitch.midi = pitches[0]
            note.quarterLength = dur
            new.append(note)
        else:
            ch = Chord(sorted(pitches))
            ch.quarterLength = dur
            new.append(ch)
    return new


def _call_claude(client, model: str, prompt: str) -> dict | None:
    """One structured-output request; returns the parsed dict or None on failure."""
    # Adaptive thinking + effort are Opus/Sonnet features; skip on Haiku.
    output_config: dict = {"format": {"type": "json_schema", "schema": _REPAIR_SCHEMA}}
    kwargs: dict = {
        "model": model,
        "max_tokens": 2000,
        "system": _SYSTEM,
        "messages": [{"role": "user", "content": prompt}],
    }
    if model.startswith(("claude-opus", "claude-sonnet")):
        kwargs["thinking"] = {"type": "adaptive"}
    if model.startswith("claude-opus"):
        output_config["effort"] = "high"
    kwargs["output_config"] = output_config

    resp = client.messages.create(**kwargs)
    text = next((b.text for b in resp.content if getattr(b, "type", None) == "text"), None)
    if text is None:
        return None
    return json.loads(text)


def repair_flagged(
    musicxml: str,
    flagged: list[int],
    instrument: str | None = None,
    client=None,
    model: str | None = None,
    max_measures: int = 40,
) -> tuple[str, RepairReport]:
    """Run Claude repair over the flagged measures; return (musicxml, report).

    ``client`` is an Anthropic client (injected in tests). When None, one is
    created from the environment; if anthropic isn't installed or no API key is
    set, this is a no-op that returns the input unchanged.
    """
    report = RepairReport()
    if not flagged:
        return musicxml, report

    model = model or DEFAULT_REPAIR_MODEL
    if client is None:
        if not _anthropic_available():
            report.warnings.append("anthropic not installed; repair skipped")
            return musicxml, report
        if not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN")):
            report.warnings.append("no ANTHROPIC_API_KEY; repair skipped")
            return musicxml, report
        import anthropic

        client = anthropic.Anthropic()

    score = load_score(musicxml)
    part = _first_part(score)
    measures = {m.number: m for m in part.getElementsByClass(Measure)}

    rng = INSTRUMENT_RANGES.get((instrument or "").lower())
    rng_text = f"{instrument} playable MIDI range {rng}" if rng else "no instrument constraint"

    issues = validate(score, instrument=instrument)
    issues_by_measure: dict[int, list[str]] = {}
    for i in issues:
        issues_by_measure.setdefault(i.measure, []).append(f"[{i.severity}] {i.rule}: {i.message}")

    for num in flagged[:max_measures]:
        m = measures.get(num)
        if m is None:
            continue
        report.attempted.append(num)
        cur_weight = _issue_weight_by_measure(score, instrument).get(num, 0)

        ts = m.getContextByClass(meter.TimeSignature)
        ks = m.getContextByClass(key.KeySignature)
        prev_m = measures.get(num - 1)
        next_m = measures.get(num + 1)
        prompt = (
            f"Time signature: {ts.ratioString if ts else 'unknown'} "
            f"(measure capacity {float(m.barDuration.quarterLength)} quarterLengths).\n"
            f"Key signature: {ks.sharps if ks else 0} sharps.\n"
            f"Instrument: {instrument or 'string instrument'} ({rng_text}).\n"
            f"Problem(s) detected in measure {num}: {'; '.join(issues_by_measure.get(num, ['flagged']))}\n\n"
            f"Previous measure: {_measure_notes_text(prev_m) if prev_m else '(none)'}\n"
            f"FLAGGED measure {num} (current OMR read): {_measure_notes_text(m)}\n"
            f"Next measure: {_measure_notes_text(next_m) if next_m else '(none)'}\n\n"
            "Return the corrected measure."
        )

        try:
            data = _call_claude(client, model, prompt)
        except Exception as exc:  # noqa: BLE001 - repair must never crash the pipeline
            log.warning("repair: Claude call failed for measure %d: %s", num, exc)
            report.warnings.append(f"measure {num}: {exc}")
            report.skipped.append(num)
            continue

        if not data or not data.get("notes"):
            report.skipped.append(num)
            continue

        candidate = _build_measure(m, data["notes"])
        # Apply, re-validate, and keep only if the measure got strictly better.
        part.replace(m, candidate)
        new_weight = _issue_weight_by_measure(score, instrument).get(num, 0)
        if new_weight < cur_weight:
            measures[num] = candidate
            report.repaired.append(num)
            log.info(
                "repair: measure %d improved (weight %d->%d, confidence %.2f)",
                num, cur_weight, new_weight, float(data.get("confidence", 0)),
            )
        else:
            part.replace(candidate, m)  # revert — Claude didn't help
            report.skipped.append(num)

    return normalize(score), report
