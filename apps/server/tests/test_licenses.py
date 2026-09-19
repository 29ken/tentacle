"""Every dependency linked into the shipped client must carry a licence we have read.

Tentacle has no LICENSE file, which means all rights reserved, and the client is
distributed as a signed binary through the App Store. A GPL/AGPL/SSPL package
compiled into that binary makes the whole thing a combined work under that
licence — the entire client's source, offered to anyone who asks. That is not a
theoretical reading: it is what sent `pitchfinder` (GPLv3-or-later, inherited from
aubio) out of the tree and produced `apps/app/src/pitch/yin.ts`.

Nothing caught that for the life of the dependency. This is what would have.

The gate is an ALLOW-list, not a deny-list. The first version of it named the
copyleft families (GPL, AGPL, SSPL, CPAL, OSL, EUPL) and let everything else
through — which meant a package declaring `UNLICENSED`, `SEE LICENSE IN LICENSE`,
a licence nobody here has read, or a family the regex did not know, passed as
quietly as MIT did. A deny-list can only refuse what its author already thought of.
An allow-list refuses everything its author has not, and the cost of that — an
unusual-but-fine licence blocks a PR until someone reads it and adds the id — is
exactly the review step that was missing.

It reads `package-lock.json` rather than shelling out to a licence tool, so it
needs no new dependency of its own.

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

# SPDX identifiers a shipped package may carry. This is exactly the set the tree
# shipped on the day the allow-list replaced the deny-list, plus the permissive
# neighbours those packages are most likely to move to. Growing it is a one-line
# change — but a deliberate one: read the licence text first, and only add an id
# whose terms permit linking into a proprietary binary with attribution at most.
ALLOWED: frozenset[str] = frozenset(
    {
        "MIT",
        "ISC",
        "0BSD",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "Apache-2.0",
        "BlueOak-1.0.0",
        "Unlicense",
        "CC0-1.0",
        "CC-BY-4.0",
        "OFL-1.1",
        "MPL-2.0",
        "Python-2.0",
        "PSF-2.0",
        "Zlib",
        "WTFPL",
        "Artistic-2.0",
    }
)

# For history: the families the deny-list version refused. Strong copyleft —
# linking into a proprietary binary is what these forbid. LGPL was deliberately
# absent even then: it permits dynamic linking, and judging whether a bundled build
# satisfies it is a case-by-case reading. None of them is in ALLOWED, so the
# allow-list refuses them the same way — but it also refuses the ones this regex
# never knew about.
#   COPYLEFT = re.compile(r"\b(?:A?GPL|SSPL|CPAL|OSL|EUPL)\b", re.I)

# Packages whose licence npm does not record, mapped to the SPDX id read from the
# package's own repository. The id is then judged like any other, so a hand-read
# licence still has to be one we accept — this is a place to record what was
# found, not a way around the list.
LICENCE_READ_FROM_REPO: dict[str, str] = {}

_TOKEN = re.compile(r"\(|\)|\bAND\b|\bOR\b|[^\s()]+", re.I)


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


def _allowed(expr: str) -> bool:
    """Does an SPDX expression grant us at least one acceptable set of terms?

    `A OR B` is the package offering a choice, so it passes if ANY arm is allowed —
    `(MIT OR GPL-3.0-or-later)` is fine, we take MIT. `A AND B` is both sets of
    terms applying at once, so EVERY arm must be allowed. Parentheses nest in the
    usual way. Anything that is not an id from ALLOWED — `UNLICENSED`, `SEE LICENSE
    IN …`, a `WITH` exception, a typo, an id nobody here has read — is refused: the
    point of the allow-list is that the unknown fails rather than passing on the
    strength of not matching a pattern.
    """
    tokens = _TOKEN.findall(expr)
    pos = 0
    malformed = False  # a dangling operator or stray bracket: refuse, whatever the arms say

    def parse_or() -> bool:
        nonlocal pos
        ok = parse_and()
        while pos < len(tokens) and tokens[pos].upper() == "OR":
            pos += 1
            ok = parse_and() or ok
        return ok

    def parse_and() -> bool:
        nonlocal pos
        ok = parse_atom()
        while pos < len(tokens) and tokens[pos].upper() == "AND":
            pos += 1
            ok = parse_atom() and ok
        return ok

    def parse_atom() -> bool:
        nonlocal pos, malformed
        if pos >= len(tokens):
            malformed = True
            return False
        tok = tokens[pos]
        pos += 1
        if tok == "(":
            ok = parse_or()
            if pos < len(tokens) and tokens[pos] == ")":
                pos += 1
                return ok
            malformed = True  # unbalanced — not an expression we can vouch for
            return False
        if tok == ")" or tok.upper() in ("AND", "OR"):
            malformed = True
            return False
        return tok in ALLOWED

    if not tokens:
        return False
    ok = parse_or()
    return ok and pos == len(tokens) and not malformed


def _offenders(packages: dict) -> list[str]:
    """Every shipped third-party package whose licence the allow-list refuses."""
    out = []
    for path, meta in packages.items():
        if not isinstance(meta, dict) or meta.get("dev"):
            continue  # dev-only is never distributed — see the module docstring
        if not _is_third_party(path, meta):
            continue
        name = path.split("node_modules/")[-1]
        licence = meta.get("license")
        if isinstance(licence, list):  # older lockfiles use a list of objects
            licence = " OR ".join(str(x.get("type", x)) for x in licence)
        if not licence:
            licence = LICENCE_READ_FROM_REPO.get(name)
        if not licence:
            out.append(f"{name} — (no licence recorded)")
        elif not _allowed(str(licence)):
            out.append(f"{name} — {licence}")
    return out


def _explain(offenders: list[str]) -> str:
    return (
        "shipped package(s) whose licence is not on the allow-list:\n  "
        + "\n  ".join(sorted(offenders))
        + "\n\nThe client ships as a proprietary binary, so every package linked into "
        "it must be under terms we have read and accepted. If the licence is "
        "permissive and simply new here, read its text and add the SPDX id to "
        "ALLOWED in apps/server/tests/test_licenses.py. If the lockfile records no "
        "licence, read it from the package's repository and record it in "
        "LICENCE_READ_FROM_REPO. If it is copyleft, UNLICENSED, or custom, replace "
        "the package — or make it a devDependency if it is genuinely never shipped."
    )


def test_every_shipped_package_is_under_an_allowed_licence():
    offenders = _offenders(_packages())
    assert not offenders, _explain(offenders)


@pytest.mark.parametrize(
    "expr",
    [
        "UNLICENSED",
        "SEE LICENSE IN LICENSE",
        "GPL-3.0-or-later",
        "LGPL-2.1",
        "(MIT AND GPL-3.0-only)",
        "Apache-2.0 WITH LLVM-exception",
        "MIT OR",
        "(MIT",
        "Custom",
        "",
    ],
)
def test_unknown_or_restrictive_terms_are_refused(expr):
    assert not _allowed(expr), expr


@pytest.mark.parametrize(
    "expr",
    [
        "MIT",
        "(MIT OR GPL-3.0-or-later)",
        "(MIT AND Zlib)",
        "(BSD-2-Clause OR MIT OR Apache-2.0)",
        "MIT OR (GPL-2.0-only AND Apache-2.0)",
        "(ISC AND (MIT OR GPL-2.0-only))",
    ],
)
def test_expressions_with_an_acceptable_reading_pass(expr):
    assert _allowed(expr), expr


def test_a_package_declaring_unlicensed_fails_the_gate():
    """The deny-list let this exact shape through: `UNLICENSED` matches no copyleft
    pattern and is a declared licence, so both of the old assertions were satisfied
    by a package that grants no rights at all."""
    packages = {
        "": {"name": "tentacle"},
        "apps/app": {"name": "@tentacle/app"},
        "node_modules/@tentacle/app": {"resolved": "apps/app", "link": True},
        "node_modules/fine": {"version": "1.0.0", "license": "MIT"},
        "node_modules/no-rights": {"version": "1.0.0", "license": "UNLICENSED"},
        "node_modules/silent": {"version": "1.0.0"},
        "node_modules/gpl-tool": {"version": "1.0.0", "license": "GPL-3.0", "dev": True},
    }
    assert _offenders(packages) == [
        "no-rights — UNLICENSED",
        "silent — (no licence recorded)",
    ]
