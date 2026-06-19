"""OMR accuracy evaluation loop (Phase 1 measurement).

Generates a labeled ground-truth corpus, renders it to images, runs it through
the OMR pipeline, and scores the result per category — the harness that makes the
"99%" target measurable and the engine improvable run over run.

  corpus.py     generate diverse labeled ground-truth MusicXML (scales, fast runs,
                double stops, accidentals, dotted rhythms, meters, keys, ledger…)
  render.py     MusicXML -> PNG headless (verovio + resvg), optional scan degrade
  benchmark.py  render -> OMR -> compare -> per-category accuracy report

See ``python -m app.omr.eval.benchmark --help``. Rendering needs verovio + resvg-py
(both in requirements.txt under Dev/test); the engines are the usual ones
(``vision`` needs ANTHROPIC_API_KEY, ``oemer`` runs locally).
"""

from .benchmark import (
    BenchItem,
    BenchmarkReport,
    SampleResult,
    compare_reports,
    load_corpus_dir,
    run_benchmark,
)
from .corpus import (
    CATEGORIES,
    DEFAULT_INSTRUMENTS,
    STRING_INSTRUMENTS,
    CorpusSample,
    Instrument,
    generate_corpus,
    write_corpus,
)
from .render import PRESETS, DegradeSpec, RenderError, render_available, render_png

__all__ = [
    "CATEGORIES",
    "DEFAULT_INSTRUMENTS",
    "STRING_INSTRUMENTS",
    "CorpusSample",
    "Instrument",
    "generate_corpus",
    "write_corpus",
    "DegradeSpec",
    "PRESETS",
    "RenderError",
    "render_available",
    "render_png",
    "BenchItem",
    "BenchmarkReport",
    "SampleResult",
    "run_benchmark",
    "load_corpus_dir",
    "compare_reports",
]
