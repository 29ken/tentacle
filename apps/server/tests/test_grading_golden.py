"""Grading-parity GOLDEN lock — the engine's outputs on the real-takes eval set.

test_regression_real.py guards broad FLOORS on an external corpus — but that corpus
is a clone nobody has checked out, so it skips everywhere including CI. This file runs
over the VENDORED eval set (recording_protocol/real — ground truth by construction,
see VALIDATION.md) and does both halves itself: it locks the EXACT per-take numbers
the grader currently produces, so any change to the scoring pipeline shows up as a
reviewable golden diff instead of silent drift, and at the bottom it asserts the
ABSOLUTE floors, so a change that degrades the grade cannot be re-blessed through the
goldens. It reuses the harness in scripts/eval_real_takes.py — the same analysis path
as /analyze.

After an INTENTIONAL grading change, regenerate and commit the goldens:

    TENTACLE_UPDATE_GOLDEN=1 pytest tests/test_grading_golden.py
    git add tests/golden/real_takes.json

Counts (notes / wrong / missing / octave) must match exactly; measured floats get
a small tolerance so decode/FP jitter across macOS versions can't flake the lock.
"""

import json
import os
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

import pytest

from scripts.eval_real_takes import (
    _REAL,
    SINGLE,
    _cross_checks,
    _grade,
    _is_lab,
    _measured,
    _reffree,
    _sheet_for,
    _to_wav,
)

GOLDEN = Path(__file__).parent / "golden" / "real_takes.json"
UPDATE = os.environ.get("TENTACLE_UPDATE_GOLDEN") == "1"

pytestmark = pytest.mark.skipif(
    shutil.which("afconvert") is None,
    reason="needs afconvert (macOS) to decode the .m4a takes",
)

def _vendored_takes() -> list[str]:
    """The COMMITTED takes — not every .m4a sitting in the directory.

    The eval set is vendored on purpose (see the module docstring) and the
    goldens are committed beside it, so the lock is over a fixed set. Globbing
    the working tree instead made it depend on the machine it ran on: a scratch
    recording dropped into recording_protocol/real — exactly what that directory
    is for while tuning the grader — gets parametrized in, finds no golden, and
    fails the suite with "regenerate the goldens" while nothing about the grader
    has changed. Ask git which takes are actually part of the eval set, and fall
    back to the glob only when git cannot answer (a source export with no .git).
    """
    try:
        listed = subprocess.run(
            ["git", "ls-files", "-z", "--", "*.m4a"],
            cwd=_REAL,
            capture_output=True,
            check=True,
            text=True,
            timeout=30,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return sorted(p.stem for p in _REAL.glob("*.m4a"))
    tracked = sorted(Path(name).stem for name in listed.split("\0") if name)
    # An empty answer means "not a git checkout", not "the eval set is empty".
    # Letting it through would quietly reduce the lock to zero cases and pass.
    return tracked or sorted(p.stem for p in _REAL.glob("*.m4a"))


TAKES = _vendored_takes()

EXACT = {"notes", "wrong", "missing", "octave"}
TOLERANCE = {"max_hz": 10.0, "vib_rate": 0.25}
DEFAULT_TOLERANCE = 0.5


@lru_cache(maxsize=None)
def _metrics(name: str) -> dict:
    # Cached because one call is an afconvert decode plus a full analysis pass, and
    # two tests now want the same numbers: the golden lock below and the ground-truth
    # floors under it. Nobody mutates the returned dict.
    wav = _to_wav(_REAL / f"{name}.m4a")
    try:
        if _is_lab(name):
            return _reffree(wav)
        sheet = _sheet_for(name)
        assert sheet is not None, f"{name}: no sheet in recording_protocol/sheets"
        return _measured(_grade(wav, sheet))
    finally:
        Path(wav).unlink(missing_ok=True)


@pytest.fixture(scope="module")
def golden() -> dict:
    if UPDATE:
        fresh = {name: _metrics(name) for name in TAKES}
        GOLDEN.parent.mkdir(exist_ok=True)
        GOLDEN.write_text(json.dumps(fresh, indent=1, sort_keys=True) + "\n")
    if not GOLDEN.exists():
        pytest.fail(f"{GOLDEN} missing — regenerate: TENTACLE_UPDATE_GOLDEN=1 pytest {__file__}")
    return json.loads(GOLDEN.read_text())


def test_eval_set_matches_goldens(golden):
    assert sorted(golden) == TAKES, "takes were added/removed — regenerate the goldens"


@pytest.mark.parametrize("name", TAKES)
def test_take_matches_golden(name, golden):
    want = golden.get(name)
    assert want is not None, f"no golden for {name} — regenerate the goldens"
    got = _metrics(name)
    assert set(got) == set(want), f"{name}: metric keys changed — regenerate the goldens"
    for key in sorted(want):
        g, w = got[key], want[key]
        if g is None or w is None or key in EXACT:
            assert g == w, f"{name}.{key}: got {g!r}, golden {w!r}"
        else:
            tol = TOLERANCE.get(key, DEFAULT_TOLERANCE)
            assert g == pytest.approx(w, abs=tol), f"{name}.{key}: got {g}, golden {w} (±{tol})"


# --- Absolute floors: the grade is still GOOD, not merely unchanged ------------
#
# Everything above is drift detection, and drift detection alone cannot fail a change
# that makes the grader worse: `TENTACLE_UPDATE_GOLDEN=1` re-blesses whatever the
# engine currently says, and that is the documented way to land an intentional change.
# The absolute floors that would catch it live in test_regression_real.py — but they
# are asserted against a corpus that is not vendored (a friend's clone, multi-MB
# binaries), so on a CI checkout, and on a developer machine without that sibling
# repo, the whole module skips and asserts nothing at all.
#
# The takes vendored beside this file carry ground truth by construction — each was
# played with one specific error on purpose, see recording_protocol/VALIDATION.md —
# and scripts/eval_real_takes.py already encodes what the engine has to read off each
# one. Those checks only ever ran when a person ran the script and read the markdown.
# Run them here, so a change that degrades real-world accuracy fails instead.

_GROUND_TRUTH = sorted(set(SINGLE) & set(TAKES))


def test_the_ground_truth_table_covers_the_vendored_takes():
    """A rename on either side would quietly empty the parametrization below, and an
    empty parametrization passes."""
    orphans = sorted(set(SINGLE) - set(TAKES))
    assert not orphans, f"ground-truth checks for takes that are not vendored: {orphans}"
    assert len(_GROUND_TRUTH) >= 15, f"only {len(_GROUND_TRUTH)} takes carry a floor"


@pytest.mark.parametrize("name", _GROUND_TRUTH)
def test_take_still_reads_the_error_it_was_played_with(name):
    strand, check, expected = SINGLE[name]
    assert check(_metrics(name)), (
        f"{name} ({strand}) no longer reads as '{expected}' — measured {_metrics(name)}"
    )


def test_cross_take_ordering_still_holds():
    """The property no single take can express: a worse performance has to grade below
    its better twin. Rhythm ordering is deliberately not asserted — the four original
    rhythm takes hold an extra beat against the sheet they are graded on (they predate
    the 2026-07-13 sheet revision; see the report notes in scripts/eval_real_takes.py),
    so their ordering is a fault of the recordings and stays unassertable until they
    are re-recorded."""
    names = [n for n in TAKES if n.startswith(("val_steady_", "val_vib_"))]
    checks = [c for c in _cross_checks({n: _metrics(n) for n in names})
              if not c[0].startswith("rhythm")]
    assert len(checks) >= 2, f"cross-take ordering stopped being measurable: {checks}"
    failed = [f"{desc}: {values}" for desc, verdict, values in checks if verdict != "PASS"]
    assert not failed, "cross-take ordering broke:\n  " + "\n  ".join(failed)
