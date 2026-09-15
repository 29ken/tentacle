"""Decide whether a `pip-audit --format json` report fails the advisory gate.

Called by infra/ci/audit.sh; kept separate so tests can feed it canned reports.

    python3 infra/ci/pip_audit_gate.py <pip-audit.json> <audit-ignore.json>

pip-audit is run WITHOUT --ignore-vuln and the ignore list is applied here, because
pip-audit never says which of its ignores matched nothing: an id left in the file
after the package was bumped would stay there forever. Exit 1 on any advisory the
ignore file does not list (OSV carries no reliable severity, so every one counts),
on an ignore whose `until` date has passed, and on a dependency pip-audit could not
audit — a package it cannot find in the databases is not a pass.
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audit_ignore  # noqa: E402


def evaluate(report: dict, ignore: set[str]) -> tuple[list[str], list[str], list[str]]:
    """→ (offenders, stale ignore ids, dependencies that could not be audited)."""
    bad: list[str] = []
    seen: set[str] = set()
    unaudited: list[str] = []
    for dep in report.get("dependencies", []):
        if dep.get("skip_reason"):
            unaudited.append(f"{dep.get('name')}: {dep['skip_reason']}")
            continue
        for v in dep.get("vulns", []):
            names = {v.get("id", "")} | set(v.get("aliases", []))
            seen |= names
            if names & ignore:
                continue
            fixes = v.get("fix_versions") or []
            how = f"fixed in {', '.join(fixes)}" if fixes else "no fix yet"
            bad.append(f"{dep['name']}=={dep.get('version')} {v.get('id')} — {how}")
    stale = sorted(i for i in ignore if i not in seen)
    return sorted(bad), stale, unaudited


def main(argv: list[str]) -> int:
    try:
        import json

        report = json.load(open(argv[1], encoding="utf-8"))
    except (OSError, ValueError) as e:
        # pip-audit writes the report last, so an empty file means it stopped before
        # auditing anything — an advisory database it could not reach, a lock it could
        # not parse — and the reason is on its own stderr, which audit.sh leaves in the
        # job log for exactly this line to point at.
        print(f"::error::pip-audit produced no readable report ({e}) — it stopped before"
              " writing one; its own error, just above, says why")
        return 1
    ignores = audit_ignore.load(argv[2], "pip")
    bad, stale, unaudited = evaluate(report, ignores.ids)
    failed = False
    for p in ignores.problems:
        print(f"::error::audit-ignore.json (pip) {p}")
        failed = True
    for e in ignores.expired:
        print(f"::error::audit-ignore.json (pip) entry has expired — look again: {e}")
        failed = True
    for s in stale:
        print(f"::warning::audit-ignore.json lists {s} (pip) but nothing matches it any more — delete the entry")
    for u in unaudited:
        print(f"::error::pip-audit could not audit {u}")
        failed = True
    if bad:
        print("::error::pip-audit found advisories in apps/server/requirements.lock.txt:")
        for b in bad:
            print(f"      {b}")
        print("    Fix: bump the package in requirements.txt and regenerate the lock")
        print("    (scripts/lock_requirements.sh); or, with a reason and an `until` date,")
        print("    add the id to infra/ci/audit-ignore.json.")
        failed = True
    if not failed:
        print("    pip: no known advisories in the lock")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
