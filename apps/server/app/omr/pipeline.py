"""OMR pipeline orchestration (Phase 1).

Wires the accuracy layers into one call:

    preprocess  -> deskew/denoise/contrast + PDF/HEIC/raster -> clean PNG
    engine      -> oemer + Audiveris ensemble w/ voting (or StubEngine in CI)
    normalize   -> round-trip through music21 to canonical MusicXML
    validate    -> deterministic music-rule checks -> flagged measures
    repair      -> Claude fixes flagged measures (guarded; assist-only)
    validate    -> re-check so flagged_measures reflects post-repair state
    emit        -> write MusicXML + return PipelineResult

The remaining layer (audio cross-check, docs/ARCHITECTURE.md) slots in after repair using
the same flagged-measures hand-off; it needs Phase 5 audio infra.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from pathlib import Path

from .engines import OmrEngine, OmrResult, ProgressCallback
from .musicxml import load_score, normalize
from .preprocess import preprocess
from .repair import repair_flagged
from .validators import ValidationIssue, flagged_measures, validate

log = logging.getLogger("tentacle.omr")


@dataclass
class PipelineResult:
    musicxml: str
    engine: str
    flagged_measures: list[int]
    issues: list[ValidationIssue]
    warnings: list[str] = field(default_factory=list)
    musicxml_path: str | None = None
    repaired_measures: list[int] = field(default_factory=list)


def run_pipeline(
    image_path: str | Path,
    engine: OmrEngine,
    instrument: str | None = None,
    out_path: str | Path | None = None,
    on_progress: ProgressCallback | None = None,
    enable_repair: bool = True,
    repair_client=None,
) -> PipelineResult:
    """Run one image/PDF through the OMR pipeline to validated MusicXML.

    ``on_progress(stage, fraction)`` is called as work advances so callers (the
    job queue, the UI) can show what's happening — OMR can take minutes.

    ``enable_repair`` runs the Claude repair layer on flagged measures (a no-op
    if anthropic/an API key is absent). ``repair_client`` injects a client (tests).
    """
    def progress(stage: str, frac: float | None) -> None:
        if on_progress:
            on_progress(stage, frac)

    source = Path(image_path)
    t0 = time.monotonic()

    # PDF/HEIC/any raster -> clean PNG. Returns a NEW temp file we must remove.
    progress("Preparing image", 0.04)
    t = time.monotonic()
    prepped = preprocess(source)
    log.info("pipeline: preprocess in %.1fs", time.monotonic() - t)
    try:
        t = time.monotonic()
        raw: OmrResult = engine.run(prepped, on_progress=on_progress)
        log.info("pipeline: engine '%s' in %.1fs", raw.engine, time.monotonic() - t)
    finally:
        if prepped != source:
            prepped.unlink(missing_ok=True)

    # Normalize to canonical MusicXML (also validates it parses).
    progress("Normalizing MusicXML", 0.98)
    score = load_score(raw.musicxml)
    canonical = normalize(score)
    canonical_score = load_score(canonical)

    progress("Validating measures", 0.96)
    issues = validate(canonical_score, instrument=instrument)
    flagged = flagged_measures(issues)
    warnings = list(raw.warnings)

    # Claude targeted repair on flagged measures (assist-only, guarded). No-op
    # when there's nothing flagged or no API key; re-validate so the returned
    # flagged_measures reflect what's actually left for human review.
    repaired: list[int] = []
    if enable_repair and flagged:
        progress("Repairing flagged measures", 0.98)
        t = time.monotonic()
        canonical, repair_report = repair_flagged(
            canonical, flagged, instrument=instrument, client=repair_client
        )
        repaired = repair_report.repaired
        warnings.extend(repair_report.warnings)
        if repaired:
            canonical_score = load_score(canonical)
            issues = validate(canonical_score, instrument=instrument)
            flagged = flagged_measures(issues)
        log.info(
            "pipeline: repair in %.1fs — %d repaired, %d still flagged",
            time.monotonic() - t, len(repaired), len(flagged),
        )

    log.info(
        "pipeline: done in %.1fs total — %d issue(s), %d flagged measure(s)",
        time.monotonic() - t0,
        len(issues),
        len(flagged),
    )
    progress("Done", 1.0)

    musicxml_path: str | None = None
    if out_path is not None:
        out = Path(out_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(canonical, encoding="utf-8")
        musicxml_path = str(out)

    return PipelineResult(
        musicxml=canonical,
        engine=raw.engine,
        flagged_measures=flagged,
        issues=issues,
        warnings=warnings,
        musicxml_path=musicxml_path,
        repaired_measures=repaired,
    )
