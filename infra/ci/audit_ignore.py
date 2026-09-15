"""Read infra/ci/audit-ignore.json for one ecosystem.

Shared by npm_audit_gate.py and pip_audit_gate.py so the two cannot disagree about
what an entry is. An entry is a decision with a shelf life:

    "GHSA-xxxx-yyyy-zzzz": {"reason": "why shipping with it is acceptable for now",
                            "until": "2026-10-15"}

`until` is the date to look again. Past it the gate fails — the advisory is back on
the table until someone either applies the fix that may have landed since or renews
the entry with a fresh date and a reason that still holds. A free-text reason alone
("no fix yet", in September) is a decision that never comes up for review: the fix
ships in October, the advisory still matches the still-installed version, and the
entry goes on waving it through for as long as nobody happens to read the file.
"""
from __future__ import annotations

import datetime as _dt
import json
from typing import NamedTuple


class Ignores(NamedTuple):
    ids: set[str]              # every listed id, expired or not, for stale detection
    expired: list[str]         # "id (until YYYY-MM-DD): reason" — the gate fails on these
    problems: list[str]        # malformed entries — the gate fails on these too


def load(path: str, ecosystem: str, today: _dt.date | None = None) -> Ignores:
    today = today or _dt.date.today()
    data = json.load(open(path, encoding="utf-8"))
    ids: set[str] = set()
    expired: list[str] = []
    problems: list[str] = []
    for key, entry in data.get(ecosystem, {}).items():
        ids.add(key)
        if not isinstance(entry, dict):
            problems.append(f"{key}: an entry is {{\"reason\": …, \"until\": \"YYYY-MM-DD\"}}, not {entry!r}")
            continue
        reason = entry.get("reason")
        if not isinstance(reason, str) or len(reason.strip()) <= 20:
            problems.append(f"{key}: needs a real reason (a sentence, not a shrug)")
        try:
            until = _dt.date.fromisoformat(str(entry.get("until")))
        except ValueError:
            problems.append(f"{key}: needs an `until` date, YYYY-MM-DD, to look again")
            continue
        if until < today:
            expired.append(f"{key} (until {until.isoformat()}): {reason}")
    return Ignores(ids, expired, problems)
