"""Ensemble reconciliation / voting (Phase 1, accuracy layer 2 — the second half).

No single OMR engine is trusted alone (docs/ARCHITECTURE.md). Two *independent* engines —
oemer (CNN) and Audiveris (classical CV) — make different mistakes, so where they
disagree we can often tell which one is right *without* a human, using the same
deterministic music rules the validators use: a measure whose durations sum
correctly is almost certainly the better read than one that doesn't.

``reconcile`` aligns the engines' outputs **by measure number** and, for each
measure, keeps the candidate with the fewest rule violations (errors weighted far
above warnings), preferring the primary engine on a tie. The winning measures are
spliced into the primary score's skeleton, so clefs/keys/structure stay coherent.

``EnsembleEngine`` wraps this behind the ``OmrEngine`` interface: it runs every
available engine, reconciles, and degrades gracefully — if only oemer is present
(Audiveris needs a separately-installed JVM binary), it just returns oemer's read.

Scope note: alignment is by measure number, which suits Tentacle's monophonic
single-staff target. If the engines disagree on the *number* of measures (a whole
bar dropped), only measures present in the primary are voted on; the rest fall
through to the primary read and get caught downstream by the validators + review.
"""

from __future__ import annotations

import copy
import logging
from dataclasses import dataclass, field

from music21 import stream
from music21.stream import Measure

from .engines import (
    EngineUnavailableError,
    OmrEngine,
    OmrEngineError,
    OmrResult,
    ProgressCallback,
)
from .musicxml import _first_part, load_score, normalize
from .validators import validate

log = logging.getLogger("tentacle.omr")

# How much a single rule violation counts against a measure. Errors (a measure
# that doesn't add up, a dropped bar) are decisive; warnings (an odd pitch) only
# break near-ties.
_ERROR_WEIGHT = 10
_WARNING_WEIGHT = 1


@dataclass
class ReconcileReport:
    engines: list[str]
    # measure number -> engine name that won it
    votes: dict[int, str] = field(default_factory=dict)
    # measures the primary lost to another engine (the disagreements we fixed)
    overrides: list[int] = field(default_factory=list)


def _issue_weight_by_measure(score: stream.Score, instrument: str | None) -> dict[int, int]:
    """Total rule-violation weight per measure for one engine's score."""
    weights: dict[int, int] = {}
    for issue in validate(score, instrument=instrument):
        w = _ERROR_WEIGHT if issue.severity == "error" else _WARNING_WEIGHT
        weights[issue.measure] = weights.get(issue.measure, 0) + w
    return weights


def _measures_by_number(score: stream.Score) -> dict[int, Measure]:
    return {m.number: m for m in _first_part(score).getElementsByClass(Measure)}


def reconcile(
    results: list[OmrResult], instrument: str | None = None
) -> tuple[str, ReconcileReport]:
    """Vote across engine outputs measure-by-measure; return combined MusicXML.

    ``results`` is primary-first. With a single result this is a passthrough.
    """
    if not results:
        raise OmrEngineError("reconcile: no engine results to combine")

    primary = results[0]
    if len(results) == 1:
        return primary.musicxml, ReconcileReport(engines=[primary.engine])

    # Parse each engine's output and pre-compute its per-measure penalty.
    parsed = []
    for r in results:
        score = load_score(r.musicxml)
        parsed.append(
            (
                r.engine,
                score,
                _issue_weight_by_measure(score, instrument),
                _measures_by_number(score),
            )
        )

    primary_engine, primary_score, primary_weights, primary_measures = parsed[0]
    primary_part = _first_part(primary_score)

    report = ReconcileReport(engines=[p[0] for p in parsed])
    for num, pm in primary_measures.items():
        best_engine = primary_engine
        best_weight = primary_weights.get(num, 0)
        best_measure = pm
        # Only a *strictly* lower penalty unseats the primary — ties stay primary.
        for engine, _score, weights, measures in parsed[1:]:
            cand = measures.get(num)
            if cand is None:
                continue
            cand_weight = weights.get(num, 0)
            if cand_weight < best_weight:
                best_weight, best_engine, best_measure = cand_weight, engine, cand
        report.votes[num] = best_engine
        if best_measure is not pm:
            primary_part.replace(pm, copy.deepcopy(best_measure))
            report.overrides.append(num)

    if report.overrides:
        log.info(
            "reconcile: %d/%d measure(s) overridden by a secondary engine: %s",
            len(report.overrides),
            len(primary_measures),
            report.overrides,
        )
    return normalize(primary_score), report


class EnsembleEngine:
    """Run several engines and reconcile their reads into one MusicXML.

    Engines are tried primary-first (oemer, then Audiveris). Unavailable engines
    are skipped; engines that raise mid-run are recorded as warnings and dropped.
    As long as one engine produces output, the ensemble succeeds.
    """

    name = "ensemble"

    def __init__(self, engines: list[OmrEngine], instrument: str | None = None) -> None:
        if not engines:
            raise ValueError("EnsembleEngine needs at least one engine")
        self._engines = engines
        self._instrument = instrument

    def available(self) -> bool:
        return any(e.available() for e in self._engines)

    def run(self, image_path, on_progress: ProgressCallback | None = None) -> OmrResult:
        available = [e for e in self._engines if e.available()]
        if not available:
            raise EngineUnavailableError(
                "no OMR engine available (need oemer and/or Audiveris)"
            )

        results: list[OmrResult] = []
        warnings: list[str] = []
        for engine in available:
            try:
                results.append(engine.run(image_path, on_progress=on_progress))
            except Exception as exc:  # noqa: BLE001 - one engine failing is non-fatal
                log.warning("ensemble: engine '%s' failed: %s", engine.name, exc)
                warnings.append(f"{engine.name} failed: {exc}")

        if not results:
            raise OmrEngineError(f"all ensemble engines failed: {warnings}")

        combined, report = reconcile(results, instrument=self._instrument)
        for r in results:
            warnings.extend(f"{r.engine}: {w}" for w in r.warnings)
        if report.overrides:
            warnings.append(
                f"reconciled {len(report.overrides)} measure(s) across "
                f"{'+'.join(report.engines)}"
            )
        engine_name = "ensemble(" + "+".join(r.engine for r in results) + ")"
        return OmrResult(musicxml=combined, engine=engine_name, warnings=warnings)
