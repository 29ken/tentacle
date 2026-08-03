"""Flag low-quality catalog rows — report only, never delete.

A crowd-sourced corpus carries a tail of rows that are technically valid MusicXML
but not something to hand a student: joke uploads, work-in-progress sketches,
filenames that leaked into the title field, and text that was decoded with the
wrong codec on the way in.

Measured over the 9,956-row deployed PDMX catalog:

    298  (3.0%)  no composer at all
    180  (1.8%)  composer is a bare lowercase handle — an uploader, not a composer
    107  (1.1%)  mojibake ("Antonín DvoÅák")
     62  (0.6%)  fewer than 40 notes
     22  (0.2%)  the title is a filename
     11  (0.1%)  marked WIP/test
      6  (0.1%)  joke upload
      2  (0.0%)  untitled

649 rows (6.5%) trip at least one, but only 81 (0.8%) are unusable *as practice
material* — the rest are badly labelled, not bad. So the corpus is mostly fine and
the real cost is metadata quality, which is why nothing here deletes. ``score_row``
returns the reasons a row looks weak and lets the caller decide: exclude from a
curated subset, sort it down, or just show the count. Deciding what a student
should never see is a judgement call about content, and it belongs to a person.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# Text that survived a UTF-8-decoded-as-Latin-1 round trip. "Clopoțelul" reaches
# the catalog as "ClopoÈelul" and "orchestră" as "orchestrÄ" — the ț/ă became an
# uppercase Latin-1 letter and the UTF-8 continuation byte was dropped somewhere
# upstream (there are no C1 control characters left to key on). What remains is a
# reliable tell of its own: an uppercase accented letter sitting MID-WORD, which
# real orthography never produces. The "Ã©" digraph is kept for sources that do
# preserve the second byte.
_MOJIBAKE_RE = re.compile(
    "[a-z][\u00c0-\u00de]|[\u00c3\u00c2][\u00a4\u00a8\u00a9\u00b6\u00bc]"
)
_JOKE_RE = re.compile(
    r"\b(but it('?s| is)?\b|meme|shitpost|earrape|troll|goes hard|but every|"
    r"gone wrong|cursed|in \d+ styles)\b",
    re.IGNORECASE,
)
_WIP_RE = re.compile(r"\b(wip|work in progress|test|draft|asdf|unfinished)\b", re.IGNORECASE)
_FILENAME_RE = re.compile(r"\.(mid|midi|mscz|musicxml|xml|pdf)\b|\w_{1,}\w", re.IGNORECASE)
_UNTITLED_RE = re.compile(r"^\s*(untitled|no title|new score|score analysis)\b", re.IGNORECASE)
_HANDLE_RE = re.compile(r"^[a-z0-9_.-]{2,20}$")

MIN_NOTES = 40


@dataclass(frozen=True)
class Verdict:
    reasons: tuple[str, ...]

    @property
    def is_weak(self) -> bool:
        return bool(self.reasons)

    @property
    def blocks_study(self) -> bool:
        """Reasons that make a row unusable *as practice material*, as opposed to
        merely badly labelled. A missing composer is a metadata gap; a joke upload
        or a 12-note stub is not something to practise."""
        blocking = {"joke", "wip", "too-short", "untitled"}
        return any(r in blocking for r in self.reasons)


def score_row(row: dict) -> Verdict:
    """Why this row looks weak, if it does. Empty reasons = looks fine."""
    title = (row.get("title") or "").strip()
    composer = (row.get("composer") or "").strip()
    notes = row.get("n_notes") or 0
    reasons: list[str] = []

    if not composer:
        reasons.append("no-composer")
    elif _HANDLE_RE.match(composer):
        # "ifrim", "tesbia" — a username in the composer column.
        reasons.append("composer-is-handle")
    if not title:
        reasons.append("no-title")
    if _UNTITLED_RE.match(title):
        reasons.append("untitled")
    if _JOKE_RE.search(title):
        reasons.append("joke")
    if _WIP_RE.search(title):
        reasons.append("wip")
    if _FILENAME_RE.search(title):
        reasons.append("filename-title")
    if _MOJIBAKE_RE.search(title) or _MOJIBAKE_RE.search(composer):
        reasons.append("mojibake")
    if 0 < notes < MIN_NOTES:
        reasons.append("too-short")
    return Verdict(tuple(reasons))


def report(rows: list[dict]) -> dict[str, int]:
    """Reason -> count over a set of rows, for sizing the problem before acting."""
    counts: dict[str, int] = {}
    for row in rows:
        for reason in score_row(row).reasons:
            counts[reason] = counts.get(reason, 0) + 1
    return dict(sorted(counts.items(), key=lambda kv: -kv[1]))
