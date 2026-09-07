"""Grading-parity GOLDEN lock — the engine's outputs on the real-takes eval set.

test_regression_real.py guards broad FLOORS on an external corpus (and skips when
that corpus is absent); this locks the EXACT per-take numbers the grader currently
produces on the VENDORED eval set (recording_protocol/real — ground truth by
construction, see VALIDATION.md), so any change to the scoring pipeline shows up
as a reviewable golden diff instead of silent drift. It reuses the harness in
scripts/eval_real_takes.py — the same analysis path as /analyze.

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
from pathlib import Path

import pytest

from scripts.eval_real_takes import (
    _REAL,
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


def _metrics(name: str) -> dict:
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
