"""OMR pipeline (Phase 1).

Stages (see docs/ARCHITECTURE.md → Phase 1 Accuracy Pipeline):
  preprocess  -> deskew / denoise / contrast / DPI-normalize           [done]
  engines     -> vision (Claude reads the page, PRIMARY) + oemer +     [done]
                 isolated Audiveris (AGPL, opt) as cross-checks
  reconcile   -> vision-led, per-measure rule-based engine voting      [done]
  validators  -> deterministic music rules (durations, range, empties) [done]
  repair      -> Claude on flagged measures only (guarded, assist)     [done]
  crosscheck  -> align to reference audio (reuses Phase 5)             [todo]
  emit        -> normalized MusicXML + flagged_measures for review UI  [done]

Accuracy is measurable via ``accuracy.compare_musicxml`` against a ground-truth
test set (see app/../testdata/omr/).
"""

from .accuracy import AccuracyReport, compare_musicxml, compare_notes
from .engines import AudiverisEngine, OemerEngine, OmrEngine, OmrResult, StubEngine
from .musicxml import MeasureInfo, NoteEvent, extract_measures, extract_notes, load_score, normalize
from .pipeline import PipelineResult, run_pipeline
from .reconcile import EnsembleEngine, ReconcileReport, reconcile
from .remote import RemoteOmrEngine
from .repair import RepairReport, repair_flagged
from .validators import ValidationIssue, flagged_measures, validate
from .vision import VisionEngine, build_musicxml

__all__ = [
    "AccuracyReport",
    "compare_musicxml",
    "compare_notes",
    "AudiverisEngine",
    "OemerEngine",
    "OmrEngine",
    "OmrResult",
    "StubEngine",
    "VisionEngine",
    "RemoteOmrEngine",
    "build_musicxml",
    "EnsembleEngine",
    "ReconcileReport",
    "reconcile",
    "RepairReport",
    "repair_flagged",
    "MeasureInfo",
    "NoteEvent",
    "extract_measures",
    "extract_notes",
    "load_score",
    "normalize",
    "PipelineResult",
    "run_pipeline",
    "ValidationIssue",
    "flagged_measures",
    "validate",
]
