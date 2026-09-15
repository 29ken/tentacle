"""Decide whether an `npm audit --json` report fails the advisory gate.

Called by infra/ci/audit.sh; kept separate so tests can feed it canned reports.

    python3 infra/ci/npm_audit_gate.py <audit.json> <audit-ignore.json>

Exit 1 when any high/critical advisory is present that the ignore file does not
list, or when an ignore's `until` date has passed. Prints one line per offender with
the fix npm knows about, a warning for every ignored id that no longer matches
anything (so the ignore file cannot silently accumulate), and a warning for every
ignored id that now has a fix available — the usual reason for an entry is "no fix
yet", and the day that stops being true nothing else says so. Advisories below high
are printed as a count and do not fail.
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audit_ignore  # noqa: E402

FAILING = ("high", "critical")


def evaluate(report: dict, ignore: set[str]) -> tuple[list[str], list[str], dict]:
    """→ (offenders, stale ignore ids, the severity counts npm reported)."""
    if "error" in report and "vulnerabilities" not in report:
        raise RuntimeError(f"npm audit could not run: {report['error']}")
    counts = report.get("metadata", {}).get("vulnerabilities", {})
    bad: list[str] = []
    seen: set[str] = set()
    for name, v in report.get("vulnerabilities", {}).items():
        if v.get("severity") not in FAILING:
            continue
        for via in v.get("via", []):
            if not isinstance(via, dict):
                continue  # a bare string means "via another vulnerable package", counted there
            ghsa = str(via.get("url", "")).rsplit("/", 1)[-1]
            seen.add(ghsa)
            if ghsa in ignore:
                continue
            fix = v.get("fixAvailable")
            if fix is True:
                how = "npm audit fix"
            elif isinstance(fix, dict):
                how = f"needs {fix.get('name')}@{fix.get('version')} (semver-major)"
            else:
                how = "no fix yet"
            bad.append(f"{name} [{v['severity']}] {ghsa}: {via.get('title')} — {how}")
    stale = sorted(i for i in ignore if i not in seen)
    return sorted(bad), stale, counts


def ignored_with_a_fix(report: dict, ignore: set[str]) -> list[str]:
    """Ignored ids whose advisory npm now knows a fix for: the entry's premise has
    usually lapsed, and the ignore is the only thing keeping it out of the failure list."""
    out: list[str] = []
    for name, v in report.get("vulnerabilities", {}).items():
        fix = v.get("fixAvailable")
        if not fix:
            continue
        for via in v.get("via", []):
            if not isinstance(via, dict):
                continue
            ghsa = str(via.get("url", "")).rsplit("/", 1)[-1]
            if ghsa in ignore:
                how = "npm audit fix" if fix is True else f"{fix.get('name')}@{fix.get('version')}"
                out.append(f"{ghsa} ({name}): {how}")
    return sorted(out)


def main(argv: list[str]) -> int:
    try:
        report = json.load(open(argv[1], encoding="utf-8"))
    except (OSError, ValueError) as e:
        # npm writes its failures as JSON on stdout, so an empty file means it never
        # got as far as answering — no registry, no lockfile, an npm that is not the
        # one on the runner's PATH — and whatever it did say is on its stderr, which
        # audit.sh leaves in the job log for this line to point at. A bare traceback
        # here read as the gate breaking, not npm.
        print(f"::error::npm audit produced no readable report ({e}) — it stopped before"
              " writing one; its own error, just above, says why")
        return 1
    ignores = audit_ignore.load(argv[2], "npm")
    try:
        bad, stale, counts = evaluate(report, ignores.ids)
    except RuntimeError as e:
        print(f"::error::{e}")
        return 1
    print(f"    found: {counts}")
    failed = False
    for p in ignores.problems:
        print(f"::error::audit-ignore.json (npm) {p}")
        failed = True
    for e in ignores.expired:
        print(f"::error::audit-ignore.json (npm) entry has expired — look again: {e}")
        failed = True
    for s in stale:
        print(f"::warning::audit-ignore.json lists {s} (npm) but nothing matches it any more — delete the entry")
    for f in ignored_with_a_fix(report, ignores.ids):
        print(f"::warning::audit-ignore.json ignores {f} — a fix is available now; apply it or renew the entry with a reason that still holds")
    if failed and not bad:
        return 1
    if bad:
        print("::error::high/critical npm advisories in the tree:")
        for b in bad:
            print(f"      {b}")
        print("    Fix: `npm audit fix` (or the named upgrade); or, with a reason and a date,")
        print("    add the GHSA id to infra/ci/audit-ignore.json.")
        return 1
    print("    npm: nothing at high or critical")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
