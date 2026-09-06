"""Baseline objectionable-content filter for user text (post captions, comments).

Normalizes common obfuscation (leetspeak, repeated letters) then matches a curated
word blocklist. Matching is WHOLE-WORD — the text is tokenized with [a-z]+ and
intersected with the list — so "classical" and "Scunthorpe" are not caught by "ass"
and "cunt". This is a first-line gate, NOT a full moderation service: blocklist.txt
says where its terms came from and what it deliberately leaves out, and a deployment
at real scale should put a moderation API behind this module.
"""
from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path

_BLOCKLIST_PATH = Path(__file__).resolve().parent / "blocklist.txt"
_LEET = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s"})


@lru_cache(maxsize=1)
def _blocklist() -> frozenset[str]:
    try:
        text = _BLOCKLIST_PATH.read_text(encoding="utf-8")
    except OSError:
        return frozenset()
    return frozenset(
        ln.strip().lower() for ln in text.splitlines() if ln.strip() and not ln.startswith("#")
    )


def _normalize(text: str) -> str:
    t = text.lower().translate(_LEET)
    return re.sub(r"(.)\1{2,}", r"\1", t)  # collapse 3+ repeats: "shiiit" -> "shit"


def contains_blocked(text: str) -> bool:
    """True if a blocklisted term appears as a whole (normalized) word in `text`."""
    if not text:
        return False
    bl = _blocklist()
    if not bl:
        return False
    return bool(set(re.findall(r"[a-z]+", _normalize(text))) & bl)


def assert_clean(text: str, *, field: str = "text") -> None:
    """Raise 400 when `text` contains objectionable language (used on write paths)."""
    if contains_blocked(text):
        from fastapi import HTTPException

        raise HTTPException(
            status_code=400,
            detail=f"that {field} contains language that isn't allowed in the community",
        )
