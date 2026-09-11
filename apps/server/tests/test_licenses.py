"""No copyleft dependency may be linked into the shipped client.

Tentacle has no LICENSE file, which means all rights reserved, and the client is
distributed as a signed binary through the App Store. A GPL/AGPL/SSPL package
compiled into that binary makes the whole thing a combined work under that
licence — the entire client's source, offered to anyone who asks. That is not a
theoretical reading: it is what sent `pitchfinder` (GPLv3-or-later, inherited from
aubio) out of the tree and produced `apps/app/src/pitch/yin.ts`.

Nothing caught that for the life of the dependency. This is what would have.

It reads `package-lock.json` rather than shelling out to a licence tool, so it
needs no new dependency of its own — npm records a `license` for 662 of the 667
packages in the tree, and the five without are checked too, by name, so a package
that simply omits the field cannot slip through unnoticed.

DEV dependencies are deliberately not judged. Copyleft is an obligation on
DISTRIBUTION; a test runner or a bundler is never shipped, so a GPL one costs
nothing. `dev: true` in the lockfile is how npm records that, and it is the whole
difference between this being a real gate and being noise.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
LOCK = ROOT / "package-lock.json"

# Strong copyleft: linking into a proprietary binary is what these forbid.
# LGPL is deliberately absent — it permits dynamic linking, and judging whether a
# bundled build satisfies it is a case-by-case reading, not something to fail CI on.
COPYLEFT = re.compile(r"\b(?:A?GPL|SSPL|CPAL|OSL|EUPL)\b", re.I)

# Packages whose licence npm does not record. Listed by name so a NEW one shows up
# here as a failure rather than as silence; each has been read from its own repo.
KNOWN_UNRECORDED: set[str] = set()


def _is_third_party(path: str, meta: dict) -> bool:
    """Somebody else's package, or one of ours?

    Tentacle's own workspaces appear twice in the lockfile — once at their real path
    (`apps/app`) and once as the symlink npm puts under node_modules (`link: true`).
    Neither is a dependency: they are the thing being licensed. The repo carrying no
    LICENSE file is the open question this gate exists because of, not a finding for
    it to report on every run.
    """
    return "node_modules/" in path and not meta.get("link")


def _packages() -> dict:
    if not LOCK.exists():  # pragma: no cover - the lockfile is committed
        pytest.skip("package-lock.json not present")
    return json.loads(LOCK.read_text(encoding="utf-8")).get("packages", {})


def _is_permissive_alternative(expr: str) -> bool:
    """An SPDX expression that OFFERS a non-copyleft option, e.g.
    "(MIT OR GPL-3.0-or-later)" — taking the MIT arm is allowed, so it passes."""
    if " OR " not in expr.upper():
        return False
    arms = re.split(r"\s+OR\s+", expr.strip("()"), flags=re.I)
    return any(not COPYLEFT.search(a) for a in arms)


def test_no_copyleft_dependency_reaches_the_shipped_client():
    offenders = []
    for path, meta in _packages().items():
        if not isinstance(meta, dict) or meta.get("dev"):
            continue  # dev-only is never distributed — see the module docstring
        if not _is_third_party(path, meta):
            continue
        licence = meta.get("license")
        if isinstance(licence, list):  # older lockfiles use a list of objects
            licence = " OR ".join(str(x.get("type", x)) for x in licence)
        if not licence:
            continue  # handled by the companion test below
        if COPYLEFT.search(str(licence)) and not _is_permissive_alternative(str(licence)):
            offenders.append(f"{path or '<root>'} — {licence}")

    assert not offenders, (
        "copyleft licence(s) in the shipped dependency tree:\n  "
        + "\n  ".join(sorted(offenders))
        + "\n\nThe client ships as a proprietary binary, so linking one of these in "
        "puts the whole app under that licence. Replace the package, obtain a "
        "different licence for it, or make it a devDependency if it is genuinely "
        "never shipped."
    )


def test_every_shipped_package_declares_a_licence():
    """A package with no recorded licence is not 'fine', it is unread — and the gate
    above cannot judge what it cannot see."""
    unrecorded = []
    for path, meta in _packages().items():
        if not isinstance(meta, dict) or meta.get("dev"):
            continue
        if not _is_third_party(path, meta):
            continue
        name = path.split("node_modules/")[-1]
        if meta.get("license") or name in KNOWN_UNRECORDED:
            continue
        unrecorded.append(name or "<root>")

    assert not unrecorded, (
        "shipped package(s) with no licence recorded in the lockfile:\n  "
        + "\n  ".join(sorted(unrecorded))
        + "\n\nRead each one's licence from its own repository, then add it to "
        "KNOWN_UNRECORDED with what you found."
    )
