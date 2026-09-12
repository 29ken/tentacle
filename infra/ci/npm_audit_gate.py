"""Decide whether an `npm audit --json` report fails the advisory gate.

Called by infra/ci/audit.sh; kept separate so tests can feed it canned reports.

    python3 infra/ci/npm_audit_gate.py <audit.json> <audit-ignore.json>

Exit 1 when any high/critical advisory is present that the ignore file does not
list. Prints one line per offender with the fix npm knows about, and a warning for
every ignored id that no longer matches anything (so the ignore file cannot silently
accumulate). Advisories below high are printed as a count and do not fail.
"""
from __future__ import annotations

import json
import sys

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


def main(argv: list[str]) -> int:
    report = json.load(open(argv[1], encoding="utf-8"))
    ignore = set(json.load(open(argv[2], encoding="utf-8")).get("npm", {}))
    try:
        bad, stale, counts = evaluate(report, ignore)
    except RuntimeError as e:
        print(f"::error::{e}")
        return 1
    print(f"    found: {counts}")
    for s in stale:
        print(f"::warning::audit-ignore.json lists {s} (npm) but nothing matches it any more — delete the entry")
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
