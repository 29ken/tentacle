"""Calibrate the difficulty grade boundaries against pieces of KNOWN grade.

The scorer in ``difficulty.py`` produces a 0-100 number from the notation. That
number's ORDERING is the engine's real claim; where the grade lines fall across it
is a separate, purely empirical question, and until it is answered against published
repertoire the "grade 1-10, calibratable to RCM/ABRSM" promise is unbacked.

This module is how it gets answered. Feed it a CSV of pieces whose grade a syllabus
already states, and it reports two different things that are easy to confuse:

* **Ordering quality** (Spearman ρ, and the list of out-of-order pairs). No choice
  of boundaries can fix a bad ordering — that is a features/weights problem, and the
  per-skill subscores in the report say which dimension is responsible.
* **Banding quality** (exact and ±1-grade accuracy), which boundaries CAN fix. It
  then fits the thresholds that maximise agreement and prints them ready to paste
  over ``GRADE_BOUNDARIES``.

±1 grade is the honest target: the published syllabi disagree with each other by
about that much on the same piece, so "within one grade" is parity with the humans,
and anything claiming better is measuring the anchor list rather than the engine.

Usage::

    python -m app.library.calibrate --anchors anchors.csv          # report + fit
    python -m app.library.calibrate --anchors anchors.csv --verbose  # per-piece rows
    python -m app.library.calibrate --distribution                 # catalog histogram

Anchor CSV columns: ``ref,grade[,syllabus,title]`` where ``ref`` is one of

    path/to/score.musicxml      a file on disk
    corpus:bach/bwv66.6         a music21 bundled-corpus path
    uid:pdmx:1a2b3c             a catalog uid (served through its provider)
"""
from __future__ import annotations

import argparse
import csv
import sys
from dataclasses import dataclass

from . import difficulty

MAX_GRADE = 10


@dataclass
class Anchor:
    ref: str
    grade: int          # the published grade — ground truth
    syllabus: str
    title: str
    raw: int | None = None            # engine difficulty 0-100
    subscores: dict | None = None


def _load_score(ref: str):
    """Resolve an anchor ref to a music21 score, or None."""
    if ref.startswith("corpus:"):
        from music21 import corpus

        return corpus.parse(ref[len("corpus:"):])
    if ref.startswith("uid:"):
        from . import catalog
        from .providers import get_provider

        uid = ref[len("uid:"):]
        row = catalog.get(catalog.reader(), uid)
        if not row:
            return None
        provider = get_provider(row["source"])
        if provider is None:
            return None
        from music21 import converter

        return converter.parse(provider.musicxml(row["ext_id"]))
    from music21 import converter

    return converter.parse(ref)


def read_anchors(path: str) -> list[Anchor]:
    out: list[Anchor] = []
    with open(path, newline="", encoding="utf-8") as fh:
        # Strip comment and blank lines BEFORE the reader sees them, or a leading
        # "# …" line silently becomes the header row and every field comes back None.
        lines = [ln for ln in fh if ln.strip() and not ln.lstrip().startswith("#")]
        for row in csv.DictReader(lines):
            ref = (row.get("ref") or "").strip()
            if not ref or ref.startswith("#"):
                continue
            try:
                grade = int(float(row["grade"]))
            except (KeyError, TypeError, ValueError):
                print(f"skipping {ref}: unreadable grade", file=sys.stderr)
                continue
            out.append(
                Anchor(
                    ref=ref,
                    grade=max(1, min(MAX_GRADE, grade)),
                    syllabus=(row.get("syllabus") or "").strip(),
                    title=(row.get("title") or ref).strip(),
                )
            )
    return out


def score_anchors(anchors: list[Anchor]) -> list[Anchor]:
    """Run the engine over each anchor, in place. Unreadable anchors keep raw=None
    and are reported rather than silently dropped."""
    for a in anchors:
        try:
            result = difficulty.analyze(_load_score(a.ref))
        except Exception as exc:  # noqa: BLE001 - one bad anchor must not sink the run
            print(f"  ! {a.title}: {type(exc).__name__}: {str(exc)[:60]}", file=sys.stderr)
            continue
        if result is None:
            print(f"  ! {a.title}: nothing to grade", file=sys.stderr)
            continue
        a.raw = result.difficulty
        a.subscores = result.subscores
    return anchors


def spearman(pairs: list[tuple[float, float]]) -> float | None:
    """Rank correlation between engine difficulty and published grade. Ties are
    averaged, which matters here because published grades are heavily tied."""
    if len(pairs) < 3:
        return None

    def ranks(xs: list[float]) -> list[float]:
        order = sorted(range(len(xs)), key=lambda i: xs[i])
        out = [0.0] * len(xs)
        i = 0
        while i < len(order):
            j = i
            while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
                j += 1
            shared = (i + j) / 2 + 1
            for k in range(i, j + 1):
                out[order[k]] = shared
            i = j + 1
        return out

    rx, ry = ranks([p[0] for p in pairs]), ranks([p[1] for p in pairs])
    n = len(pairs)
    mx, my = sum(rx) / n, sum(ry) / n
    num = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    den = (sum((a - mx) ** 2 for a in rx) * sum((b - my) ** 2 for b in ry)) ** 0.5
    return None if den == 0 else num / den


def fit_boundaries(anchors: list[Anchor]) -> list[float]:
    """Thresholds t2..t10 (nine numbers) that best separate the anchors by grade.

    Two cases, because a real anchor list never covers all ten grades:

    * **Separable** — every anchor below grade g scores under every anchor at g or
      above. The boundary can go anywhere in that gap, and several boundaries often
      share one gap (with anchors at grades 1, 4 and 8, the lines for 2, 3 and 4 all
      live between the grade-1 and grade-4 clusters). They are SPREAD evenly across
      it rather than stacked on one value: stacking them would make a grade-8 anchor
      come out grade 10, since three thresholds would be cleared at once.
    * **Overlapping** — the clusters interleave, so no gap exists. The boundary is
      then the 1-D split misclassifying the fewest anchors.

    Boundaries above the top anchor grade have no evidence at all; they are spread
    between the hardest anchor and 100 so the upper grades stay reachable instead of
    silently unusable. The result is forced non-decreasing — a boundary list that
    went backwards would make ``grade_of`` incoherent.
    """
    rated = [a for a in anchors if a.raw is not None]
    if not rated:
        return list(difficulty.GRADE_BOUNDARIES)
    raws = sorted({float(a.raw) for a in rated})
    candidates = [raws[0] - 0.5] + [(x + y) / 2 for x, y in zip(raws, raws[1:])] + [raws[-1] + 0.5]
    top = raws[-1]

    # The evidence each boundary has: the gap it must fall in, or None where the
    # anchors say nothing (no piece graded that high).
    windows: list[tuple[float, float] | None] = []
    for g in range(2, MAX_GRADE + 1):
        below = [a.raw for a in rated if a.grade < g]
        above = [a.raw for a in rated if a.grade >= g]
        if not below or not above:
            windows.append(None)
            continue
        lo, hi = max(below), min(above)
        if lo >= hi:  # clusters interleave — fall back to fewest-mistakes
            best, best_cost = lo, None
            for t in candidates:
                cost = (sum(1 for r in below if r >= t) + sum(1 for r in above if r < t))
                if best_cost is None or cost < best_cost:
                    best, best_cost = t, cost
            windows.append((best, best))
        else:
            windows.append((float(lo), float(hi)))

    # Unconstrained tail: no anchor reaches these grades, so place them above the
    # hardest anchor rather than on top of a real boundary.
    for i, w in enumerate(windows):
        if w is None:
            windows[i] = (top, 100.0)

    fitted: list[float] = [0.0] * len(windows)
    i = 0
    while i < len(windows):
        j = i
        while j + 1 < len(windows) and windows[j + 1] == windows[i]:
            j += 1
        lo, hi = windows[i]
        span = j - i + 1
        for k in range(span):
            # Evenly inside the gap; a degenerate (lo == hi) window keeps its value.
            fitted[i + k] = round(lo + (hi - lo) * (k + 1) / (span + 1), 1)
        i = j + 1

    running = 0.0
    for i, value in enumerate(fitted):
        running = max(running, value)
        fitted[i] = running
    return fitted


def grade_with(boundaries: list[float], raw: float) -> int:
    g = 1
    for b in boundaries:
        if raw >= b:
            g += 1
        else:
            break
    return min(MAX_GRADE, g)


def accuracy(anchors: list[Anchor], boundaries: list[float]) -> tuple[int, int, int]:
    """(exact, within one grade, total rated)."""
    rated = [a for a in anchors if a.raw is not None]
    exact = sum(1 for a in rated if grade_with(boundaries, a.raw) == a.grade)
    near = sum(1 for a in rated if abs(grade_with(boundaries, a.raw) - a.grade) <= 1)
    return exact, near, len(rated)


def report(anchors: list[Anchor], verbose: bool = False) -> dict:
    rated = [a for a in anchors if a.raw is not None]
    if not rated:
        print("No anchors could be scored — nothing to calibrate.")
        return {}

    current = list(difficulty.GRADE_BOUNDARIES)
    fitted = fit_boundaries(anchors)
    rho = spearman([(float(a.raw), float(a.grade)) for a in rated])

    if verbose:
        print(f"{'piece':44s} {'syllabus':10s} {'says':>4s} {'raw':>4s} {'now':>4s} {'fit':>4s}")
        for a in sorted(rated, key=lambda x: (x.grade, x.raw)):
            now, fit = grade_with(current, a.raw), grade_with(fitted, a.raw)
            flag = "" if abs(fit - a.grade) <= 1 else "   <-- off by >1"
            print(
                f"{a.title[:44]:44s} {a.syllabus[:10]:10s} {a.grade:4d} "
                f"{a.raw:4d} {now:4d} {fit:4d}{flag}"
            )
        print()

    ex_now, near_now, n = accuracy(anchors, current)
    ex_fit, near_fit, _ = accuracy(anchors, fitted)
    unrated = len(anchors) - n
    print(f"anchors: {n} scored" + (f", {unrated} unreadable" if unrated else ""))
    if rho is not None:
        print(f"ordering (Spearman rho): {rho:+.3f}   [1.0 = perfect; boundaries cannot fix this]")
    print(f"current boundaries: exact {ex_now}/{n} ({100*ex_now/n:.0f}%)   "
          f"within 1 grade {near_now}/{n} ({100*near_now/n:.0f}%)")
    print(f"fitted  boundaries: exact {ex_fit}/{n} ({100*ex_fit/n:.0f}%)   "
          f"within 1 grade {near_fit}/{n} ({100*near_fit/n:.0f}%)")
    print()
    print("GRADE_BOUNDARIES: list[float] = " + repr([round(b, 1) for b in fitted]))
    if rho is not None and rho < 0.7:
        print()
        print("NOTE: ordering is weak, so re-banding is papering over a features problem.")
        print("      Compare the subscores of the out-of-order pairs before shipping these.")
    return {
        "n": n, "rho": rho, "current": current, "fitted": fitted,
        "exact_now": ex_now, "near_now": near_now,
        "exact_fit": ex_fit, "near_fit": near_fit,
    }


def distribution(db_path: str | None = None) -> dict[int, int]:
    """Grade histogram over everything already rated in the catalog — the sanity
    check on a boundary set: a curriculum ladder where 90% of pieces share one grade
    is not a ladder, however well it fits the anchors."""
    from . import catalog

    conn = catalog.connect(db_path)
    try:
        rows = conn.execute(
            "SELECT grade, count(*) AS n FROM score_difficulty GROUP BY grade ORDER BY grade"
        ).fetchall()
    except Exception:  # noqa: BLE001 - no sidecar yet
        return {}
    finally:
        conn.close()
    hist = {int(r["grade"]): int(r["n"]) for r in rows}
    total = sum(hist.values()) or 1
    for g in range(1, MAX_GRADE + 1):
        n = hist.get(g, 0)
        bar = "#" * round(40 * n / total)
        tier, sub = difficulty.band_of(g)
        print(f"  grade {g:2d} {difficulty.label_of(tier, sub):20s} {n:7d}  {bar}")
    print(f"  {'total':34s} {total:7d}")
    return hist


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Calibrate difficulty grade boundaries")
    ap.add_argument("--anchors", help="CSV of pieces with published grades")
    ap.add_argument("--verbose", action="store_true", help="print a row per anchor")
    ap.add_argument("--distribution", action="store_true", help="grade histogram over the catalog")
    args = ap.parse_args(argv)
    if args.distribution:
        distribution()
    elif args.anchors:
        report(score_anchors(read_anchors(args.anchors)), verbose=args.verbose)
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
