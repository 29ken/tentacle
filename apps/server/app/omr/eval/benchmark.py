"""OMR accuracy benchmark — the closed loop.

Renders each ground-truth score to an image, runs it through the OMR pipeline,
and scores the output against the score we started from, broken down by category
so a regression in (say) double stops can't hide behind strong scale numbers.

    truth MusicXML --render--> PNG --OMR engine--> predicted MusicXML
                          \\___________ compare ___________/
                                   note accuracy

Run it repeatedly as the engine improves; ``compare_reports`` diffs two runs so
you can see whether a change actually moved the number (and on which category).

CLI:

    python -m app.omr.eval.benchmark --engine vision --per-category 5 --out _results/omr
    python -m app.omr.eval.benchmark --engine vision --instruments cello,bass  # bass-clef only
    python -m app.omr.eval.benchmark --engine oemer --degrade scan --raw
    python -m app.omr.eval.benchmark --corpus-dir testdata/omr/real   # IMSLP + truth

The corpus spans the string family (violin/treble, viola/alto, cello & double
bass/bass clef); the report breaks accuracy down per instrument as well as per
category, so a clef the engine can't read can't hide behind a strong violin mean.

Engines come from ``app.jobs.make_engine`` (``vision`` needs ANTHROPIC_API_KEY;
``oemer`` runs locally). ``--corpus-dir`` benchmarks real scans: each ``<id>.pdf``
or ``<id>.png`` paired with a ``<id>.musicxml`` reference is scored; an image with
no reference is transcribed for inspection but not scored.
"""

from __future__ import annotations

import json
import tempfile
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

from ..accuracy import AccuracyReport, compare_musicxml
from ..engines import OmrEngine
from ..pipeline import run_pipeline
from .corpus import CorpusSample, generate_corpus
from .render import PRESETS, DegradeSpec, render_png

# Categories sorted easy->hard for the report; mirrors corpus._DIFFICULTY order.
_DIFFICULTY_ORDER = {"easy": 0, "medium": 1, "hard": 2}


@dataclass
class BenchItem:
    """One thing to score: a ground-truth score, optionally a pre-rendered image."""

    id: str
    category: str
    difficulty: str
    ground_truth_xml: str | None  # None => image-only (run, don't score)
    image_path: Path | None = None  # None => render from ground_truth_xml
    instrument: str = ""  # which string instrument (drives the range validator)


@dataclass
class SampleResult:
    id: str
    category: str
    difficulty: str
    engine: str
    note_accuracy: float | None  # None when there's no ground truth to score against
    precision: float | None
    recall: float | None
    f1: float | None
    correct: int
    wrong_pitch: int
    missed: int
    extra: int
    total_ground_truth: int
    total_predicted: int
    flagged_measures: list[int]
    elapsed_s: float
    error: str | None = None
    instrument: str = ""

    @classmethod
    def from_report(cls, item: BenchItem, engine: str, rep: AccuracyReport,
                    flagged: list[int], elapsed: float) -> "SampleResult":
        s = rep.summary()
        return cls(
            id=item.id, category=item.category, difficulty=item.difficulty, engine=engine,
            note_accuracy=s["note_accuracy"], precision=s["precision"],
            recall=s["recall"], f1=s["f1"], correct=rep.correct, wrong_pitch=rep.wrong_pitch,
            missed=rep.missed, extra=rep.extra, total_ground_truth=rep.total_ground_truth,
            total_predicted=rep.total_predicted, flagged_measures=flagged, elapsed_s=round(elapsed, 2),
            instrument=item.instrument,
        )


@dataclass
class BenchmarkReport:
    engine: str
    degrade: str
    pipeline: bool
    results: list[SampleResult] = field(default_factory=list)

    @property
    def scored(self) -> list[SampleResult]:
        return [r for r in self.results if r.note_accuracy is not None and r.error is None]

    def overall(self) -> dict:
        sc = self.scored
        n = len(sc)
        gt = sum(r.total_ground_truth for r in sc)
        correct = sum(r.correct for r in sc)
        return {
            "samples": len(self.results),
            "scored": n,
            "errored": sum(1 for r in self.results if r.error),
            # micro = pooled over every note; the headline accuracy figure.
            "note_accuracy": round(correct / gt, 4) if gt else 0.0,
            # macro = unweighted mean over samples, so a hard 2-note bar counts
            # as much as an easy 30-note one.
            "note_accuracy_macro": round(sum(r.note_accuracy for r in sc) / n, 4) if n else 0.0,
            "f1": round(sum(r.f1 for r in sc) / n, 4) if n else 0.0,
            "perfect": sum(1 for r in sc if r.note_accuracy == 1.0 and r.extra == 0),
        }

    def by_category(self) -> dict[str, dict]:
        out: dict[str, dict] = {}
        cats = sorted(
            {r.category for r in self.scored},
            key=lambda c: (_DIFFICULTY_ORDER.get(self._diff(c), 9), c),
        )
        for cat in cats:
            rows = [r for r in self.scored if r.category == cat]
            gt = sum(r.total_ground_truth for r in rows)
            correct = sum(r.correct for r in rows)
            out[cat] = {
                "difficulty": self._diff(cat),
                "n": len(rows),
                "note_accuracy": round(correct / gt, 4) if gt else 0.0,
                "f1": round(sum(r.f1 for r in rows) / len(rows), 4) if rows else 0.0,
                "perfect": sum(1 for r in rows if r.note_accuracy == 1.0 and r.extra == 0),
                "missed": sum(r.missed for r in rows),
                "wrong_pitch": sum(r.wrong_pitch for r in rows),
                "extra": sum(r.extra for r in rows),
            }
        return out

    def by_instrument(self) -> dict[str, dict]:
        """Accuracy per string instrument — surfaces a clef the engine can't read
        (e.g. cello/bass) hiding behind a strong violin average."""
        out: dict[str, dict] = {}
        for inst in sorted({r.instrument for r in self.scored if r.instrument}):
            rows = [r for r in self.scored if r.instrument == inst]
            gt = sum(r.total_ground_truth for r in rows)
            correct = sum(r.correct for r in rows)
            out[inst] = {
                "n": len(rows),
                "note_accuracy": round(correct / gt, 4) if gt else 0.0,
                "f1": round(sum(r.f1 for r in rows) / len(rows), 4) if rows else 0.0,
                "perfect": sum(1 for r in rows if r.note_accuracy == 1.0 and r.extra == 0),
            }
        return out

    def _diff(self, category: str) -> str:
        for r in self.results:
            if r.category == category:
                return r.difficulty
        return ""

    def to_dict(self) -> dict:
        return {
            "engine": self.engine,
            "degrade": self.degrade,
            "pipeline": self.pipeline,
            "overall": self.overall(),
            "by_category": self.by_category(),
            "by_instrument": self.by_instrument(),
            "results": [asdict(r) for r in self.results],
        }

    def render_table(self) -> str:
        lines = []
        o = self.overall()
        lines.append(
            f"engine={self.engine}  degrade={self.degrade}  pipeline={self.pipeline}  "
            f"samples={o['samples']} scored={o['scored']} errored={o['errored']}"
        )
        lines.append(f"{'category':<14}{'diff':<8}{'n':>3}  {'note_acc':>9}  {'f1':>6}  {'perfect':>7}  {'miss/wrong/extra':>16}")
        lines.append("-" * 76)
        for cat, c in self.by_category().items():
            mwx = f"{c['missed']}/{c['wrong_pitch']}/{c['extra']}"
            lines.append(
                f"{cat:<14}{c['difficulty']:<8}{c['n']:>3}  {c['note_accuracy']*100:>8.1f}%  "
                f"{c['f1']:>6.3f}  {c['perfect']:>3}/{c['n']:<3}  {mwx:>16}"
            )
        lines.append("-" * 76)
        lines.append(
            f"{'OVERALL':<14}{'':<8}{o['scored']:>3}  {o['note_accuracy']*100:>8.1f}%  "
            f"{o['f1']:>6.3f}  {o['perfect']:>3}/{o['scored']:<3}   (macro {o['note_accuracy_macro']*100:.1f}%)"
        )
        bi = self.by_instrument()
        if len(bi) > 1:
            lines.append("")
            lines.append(f"{'instrument':<14}{'n':>3}  {'note_acc':>9}  {'f1':>6}  {'perfect':>7}")
            lines.append("-" * 44)
            for inst, c in bi.items():
                lines.append(
                    f"{inst:<14}{c['n']:>3}  {c['note_accuracy']*100:>8.1f}%  "
                    f"{c['f1']:>6.3f}  {c['perfect']:>3}/{c['n']:<3}"
                )
        return "\n".join(lines)


def _samples_to_items(samples: list[CorpusSample]) -> list[BenchItem]:
    return [
        BenchItem(s.id, s.category, s.difficulty, s.musicxml(), image_path=None,
                  instrument=s.instrument)
        for s in samples
    ]


def load_corpus_dir(corpus_dir: str | Path) -> list[BenchItem]:
    """Pair real images (``<id>.pdf`` / ``<id>.png`` / ...) with ``<id>.musicxml`` truth.

    Images with a matching ``.musicxml`` are scored; images without are still run
    (so OMR output can be eyeballed) but produce no accuracy number.
    """
    d = Path(corpus_dir)
    img_exts = (".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp", ".heic", ".bmp")
    items: list[BenchItem] = []
    for img in sorted(d.iterdir()):
        if img.suffix.lower() not in img_exts:
            continue
        truth = img.with_suffix(".musicxml")
        gt = truth.read_text(encoding="utf-8") if truth.exists() else None
        items.append(BenchItem(img.stem, "real", "hard", gt, image_path=img))
    return items


def run_benchmark(
    items: list[BenchItem],
    engine: OmrEngine,
    *,
    degrade: str = "clean",
    pipeline: bool = True,
    enable_repair: bool = True,
    work_dir: str | Path | None = None,
    save_predictions: bool = False,
    on_sample=None,
) -> BenchmarkReport:
    """Render + transcribe + score every item; return a per-category report.

    ``pipeline`` runs the full product path (preprocess -> engine -> validators ->
    repair); ``pipeline=False`` runs the bare engine. ``work_dir`` keeps the
    rendered images + predicted MusicXML for inspection (else a temp dir).
    """
    spec: DegradeSpec = PRESETS.get(degrade, PRESETS["clean"])
    report = BenchmarkReport(engine=engine.name, degrade=degrade, pipeline=pipeline)

    tmp = None
    if work_dir is None:
        tmp = tempfile.TemporaryDirectory(prefix="omr_bench_")
        work = Path(tmp.name)
    else:
        work = Path(work_dir)
        work.mkdir(parents=True, exist_ok=True)

    try:
        for i, item in enumerate(items):
            t0 = time.monotonic()
            flagged: list[int] = []
            try:
                # Use the supplied image, or render the ground truth to one.
                if item.image_path is not None:
                    image = item.image_path
                else:
                    image = render_png(
                        item.ground_truth_xml or "", work / f"{item.id}.png",
                        degrade=spec, seed=i,
                    )
                if pipeline:
                    pres = run_pipeline(image, engine, instrument=item.instrument or None, enable_repair=enable_repair)
                    predicted_xml = pres.musicxml
                    flagged = pres.flagged_measures
                else:
                    predicted_xml = engine.run(image).musicxml
                if save_predictions:
                    (work / f"{item.id}.pred.musicxml").write_text(predicted_xml, encoding="utf-8")
            except Exception as exc:  # noqa: BLE001 - a failed sample is a data point, not a crash
                report.results.append(SampleResult(
                    id=item.id, category=item.category, difficulty=item.difficulty,
                    engine=engine.name, note_accuracy=None, precision=None, recall=None, f1=None,
                    correct=0, wrong_pitch=0, missed=0, extra=0, total_ground_truth=0,
                    total_predicted=0, flagged_measures=[], elapsed_s=round(time.monotonic() - t0, 2),
                    error=f"{type(exc).__name__}: {exc}", instrument=item.instrument,
                ))
                if on_sample:
                    on_sample(report.results[-1])
                continue

            if item.ground_truth_xml is None:
                # No reference — record that it ran, but there's nothing to score.
                res = SampleResult(
                    id=item.id, category=item.category, difficulty=item.difficulty,
                    engine=engine.name, note_accuracy=None, precision=None, recall=None, f1=None,
                    correct=0, wrong_pitch=0, missed=0, extra=0, total_ground_truth=0,
                    total_predicted=0, flagged_measures=flagged,
                    elapsed_s=round(time.monotonic() - t0, 2), instrument=item.instrument,
                )
            else:
                rep = compare_musicxml(item.ground_truth_xml, predicted_xml)
                res = SampleResult.from_report(item, engine.name, rep, flagged, time.monotonic() - t0)
            report.results.append(res)
            if on_sample:
                on_sample(res)
    finally:
        if tmp is not None:
            tmp.cleanup()

    return report


def compare_reports(before: dict, after: dict) -> str:
    """Human-readable per-category delta between two report dicts (regression check)."""
    lines = [f"{'category':<14}{'before':>9}{'after':>9}{'delta':>9}"]
    lines.append("-" * 41)
    bc, ac = before.get("by_category", {}), after.get("by_category", {})
    for cat in sorted(set(bc) | set(ac)):
        b = bc.get(cat, {}).get("note_accuracy", 0.0) * 100
        a = ac.get(cat, {}).get("note_accuracy", 0.0) * 100
        lines.append(f"{cat:<14}{b:>8.1f}%{a:>8.1f}%{a - b:>+8.1f}%")
    bo = before.get("overall", {}).get("note_accuracy", 0.0) * 100
    ao = after.get("overall", {}).get("note_accuracy", 0.0) * 100
    lines.append("-" * 41)
    lines.append(f"{'OVERALL':<14}{bo:>8.1f}%{ao:>8.1f}%{ao - bo:>+8.1f}%")
    return "\n".join(lines)


def _build_items(args) -> list[BenchItem]:
    if args.corpus_dir:
        return load_corpus_dir(args.corpus_dir)
    cats = tuple(args.categories.split(",")) if args.categories else None
    insts = tuple(args.instruments.split(",")) if args.instruments else None
    from .corpus import CATEGORIES, DEFAULT_INSTRUMENTS

    samples = generate_corpus(
        per_category=args.per_category, seed=args.seed,
        categories=cats or CATEGORIES,
        instruments=insts or DEFAULT_INSTRUMENTS,
    )
    items = _samples_to_items(samples)
    return items[: args.limit] if args.limit else items


def main(argv: list[str] | None = None) -> int:
    import argparse

    from ...jobs import make_engine

    p = argparse.ArgumentParser(description="OMR accuracy benchmark")
    p.add_argument("--engine", default="oemer", help="vision|oemer|ensemble|audiveris|remote")
    p.add_argument("--per-category", type=int, default=3)
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--categories", default="", help="comma-separated subset")
    p.add_argument("--instruments", default="",
                   help="comma-separated string instruments: violin,viola,cello,bass (default: all)")
    p.add_argument("--degrade", default="clean", choices=list(PRESETS))
    p.add_argument("--corpus-dir", default="", help="dir of real images (+ optional .musicxml truth)")
    p.add_argument("--raw", action="store_true", help="bare engine, skip the full pipeline")
    p.add_argument("--no-repair", action="store_true", help="disable the Claude repair layer")
    p.add_argument("--limit", type=int, default=0)
    p.add_argument("--out", default="", help="dir to write report.json + predictions")
    args = p.parse_args(argv)

    items = _build_items(args)
    engine = make_engine(args.engine)
    if not engine.available():
        print(f"WARNING: engine '{args.engine}' reports unavailable — results will be errors.")

    print(f"benchmarking {len(items)} samples on '{engine.name}'…")

    def progress(r: SampleResult) -> None:
        acc = "  --  " if r.note_accuracy is None else f"{r.note_accuracy*100:5.1f}%"
        flag = f" !{r.error}" if r.error else ""
        print(f"  {r.id:<18} {acc}  ({r.elapsed_s:.1f}s){flag}")

    out_dir = Path(args.out) if args.out else None
    report = run_benchmark(
        items, engine, degrade=args.degrade, pipeline=not args.raw,
        enable_repair=not args.no_repair, work_dir=out_dir,
        save_predictions=bool(out_dir), on_sample=progress,
    )
    print("\n" + report.render_table())

    if out_dir:
        (out_dir / "report.json").write_text(json.dumps(report.to_dict(), indent=2), encoding="utf-8")
        print(f"\nwrote {out_dir / 'report.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
