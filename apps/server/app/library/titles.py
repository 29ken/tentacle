"""Canonical, number-bearing score titles.

The library pulls titles from many sources (PDMX song names, MusicXML headers,
music21 metadata, ABC tune names). Work numbers arrive inconsistently — missing,
glued on ("Symphony5"), or in a dozen spellings ("caprice no.24", "Op.1 N.24",
"BWV244"). That makes pieces like "Paganini — Caprice" impossible to tell apart.

`normalize_title` rewrites a display title into a consistent, searchable form:
  "caprice no.24"            -> "Caprice No. 24"
  "Caprice 24 in A minor"    -> "Caprice No. 24 in A minor"
  "violin concerto op.35"    -> "Violin Concerto Op. 35"
  "st matthew passion bwv244"-> "St Matthew Passion BWV 244"

`compose_title` builds a title from structured metadata (work title + opus +
number + movement) when an ingester has it, then normalizes the result.

Design rule: be **conservative**. The "a bare trailing number is a work number"
rule fires ONLY after a recognised musical form (Caprice, Symphony, Sonata, …),
so pop titles like "Blink 182", "Sum 41" or "Mambo No. 5" are left alone.
Everything here is idempotent — re-running on its own output is a no-op.
"""

from __future__ import annotations

import re

# Recognised musical forms. When one is directly followed by a bare number, that
# number is the work number ("Caprice 24" -> "Caprice No. 24"). Curated to real
# classical forms (incl. common non-English spellings) to avoid pop-title clashes.
_FORMS = [
    "Caprice", "Capriccio", "Étude", "Etude", "Nocturne", "Prélude", "Prelude",
    "Sonata", "Sonatina", "Sonatine", "Symphony", "Symphonie", "Sinfonia",
    "Concerto", "Concertino", "Quartet", "Quartett", "Quintet", "Sextet",
    "Septet", "Octet", "Trio", "Waltz", "Valse", "Mazurka", "Polonaise",
    "Ballade", "Rhapsody", "Rhapsodie", "Bagatelle", "Impromptu", "Scherzo",
    "Fugue", "Fuga", "Invention", "Variation", "Variations", "Romance",
    "Intermezzo", "Minuet", "Menuet", "Gavotte", "Overture", "Ouverture",
    "Serenade", "Sérénade", "Divertimento", "Partita", "Notturno", "Gymnopédie",
    "Arabesque", "Humoresque", "Polka", "Écossaise", "Ecossaise", "Lied",
    "Nocturne", "Toccata", "Cantata", "Rondo", "Berceuse", "Barcarolle",
]
_FORM_CANON = {f.lower(): f for f in _FORMS}
_FORM_ALT = "|".join(sorted((re.escape(f) for f in _FORMS), key=len, reverse=True))

# Catalogue tokens (thematic-catalogue numbers). Only the visually-distinctive
# ones — bare "K"/"D"/"S"/"L" are too ambiguous to touch safely.
_CAT_CANON = {
    "bwv": "BWV", "hwv": "HWV", "twv": "TWV", "rv": "RV", "woo": "WoO",
    "hob": "Hob.", "sz": "Sz.", "wq": "Wq.", "bb": "BB", "kv": "KV",
}
_CAT_ALT = "|".join(sorted(_CAT_CANON, key=len, reverse=True))

_WS_RE = re.compile(r"\s+")
# "Op. 35", "opus 35", "Op.35a" -> "Op. 35a". The suffix letter must be glued to
# the digits (no space), else it would swallow the next word's initial.
_OP_RE = re.compile(r"\bop(?:us)?\.?\s*0*(\d+)([a-z])?\b", re.IGNORECASE)
# "No. 5", "no5", "Nr 5", "№5", "number 5" -> "No. 5"
_NO_RE = re.compile(r"\b(?:nos?|nr|№|numbers?|num)\.?\s*#?\s*0*(\d+)\b", re.IGNORECASE)
# Catalogue token directly followed by plain digits -> "BWV 244"
_CAT_RE = re.compile(rf"\b({_CAT_ALT})\.?\s*0*(\d+)\b", re.IGNORECASE)
# Mozart Köchel: only with the dot, so we never touch a stray "K".
_K_RE = re.compile(r"\bK\.\s*0*(\d+)([a-z])?\b")
# A form word glued/spaced before a bare number -> insert "No.".
_FORM_RE = re.compile(rf"\b({_FORM_ALT})\.?\s*#?\s*0*(\d+)\b", re.IGNORECASE)


def _op_sub(m: re.Match) -> str:
    return f"Op. {int(m.group(1))}{(m.group(2) or '').lower()}"


def _cat_sub(m: re.Match) -> str:
    return f"{_CAT_CANON[m.group(1).lower()]} {int(m.group(2))}"


def _k_sub(m: re.Match) -> str:
    return f"K. {int(m.group(1))}{(m.group(2) or '').lower()}"


def _form_sub(m: re.Match) -> str:
    form = _FORM_CANON.get(m.group(1).lower(), m.group(1))
    return f"{form} No. {int(m.group(2))}"


def normalize_title(raw: str | None) -> str:
    """Standardise number spellings in a display title. Idempotent; safe on any text."""
    if not raw:
        return raw or ""
    s = _WS_RE.sub(" ", str(raw).strip())
    if not s:
        return ""
    s = _CAT_RE.sub(_cat_sub, s)
    s = _K_RE.sub(_k_sub, s)
    s = _OP_RE.sub(_op_sub, s)
    # Form-before-number runs before the generic No. rule so "Caprice 24" becomes
    # "Caprice No. 24" (then the No. rule just keeps it canonical).
    s = _FORM_RE.sub(_form_sub, s)
    s = _NO_RE.sub(lambda m: f"No. {int(m.group(1))}", s)
    s = _WS_RE.sub(" ", s).replace(" ,", ",").strip()
    return s


_FILENAME_RE = re.compile(r"(?:^|[\s])(?:movement|mov|mvt|track)\s*\d+$", re.IGNORECASE)


def _digits(value: object) -> str | None:
    """The numeric core of an opus/number field ("Op. 35" / "24" / 24 -> "35"/"24")."""
    if value is None:
        return None
    m = re.search(r"\d+", str(value))
    return str(int(m.group(0))) if m else None


def has_work_number(title: str) -> bool:
    """True if the title already carries a work/movement number ("No. 24")."""
    return bool(re.search(r"\bno\.\s*\d", title, re.IGNORECASE) or _FORM_RE.search(title))


_has_number = has_work_number  # internal alias

_ROMAN_RE = re.compile(r"^[ivxlcdm]+$", re.IGNORECASE)
_ROMAN_VALUES = {"i": 1, "v": 5, "x": 10, "l": 50, "c": 100, "d": 500, "m": 1000}


def roman_to_int(text: str | None) -> int | None:
    """Parse a Roman numeral (incl. non-standard additive forms like "XVIIII"=19).
    Returns None if it isn't a plausible movement-sized numeral (1–199)."""
    if not text:
        return None
    s = text.strip()
    if not _ROMAN_RE.match(s):
        return None
    total = 0
    prev = 0
    for ch in reversed(s.lower()):
        v = _ROMAN_VALUES[ch]
        if v < prev:
            total -= v
        else:
            total += v
            prev = v
    return total if 0 < total < 200 else None


_BARE_NUM_RE = re.compile(r"^#?\s*0*(\d+)$")


def _join_collection(collection: str, n: int) -> str:
    return f"{collection}: No. {n}" if collection else f"No. {n}"


def disambiguate_title(file_title: str | None, collection_title: str | None) -> str:
    """Turn a per-file title (from the MusicXML itself) into a number-bearing name,
    using ``collection_title`` for context.

    Handles the PDMX case where many files share a generic collection name ("24
    Caprices…") but each file's own title carries the index — as a word ("Caprice
    19"), a bare number ("12"), or a Roman numeral ("III" -> No. 3).
    """
    coll = normalize_title(collection_title)
    s = (file_title or "").strip()
    if not s or _FILENAME_RE.search(s):
        return coll
    # A whole-string Roman numeral or bare number is a movement index.
    n = roman_to_int(s)
    if n is not None:
        return _join_collection(coll, n)
    m = _BARE_NUM_RE.match(s)
    if m:
        return _join_collection(coll, int(m.group(1)))
    norm = normalize_title(s)
    if has_work_number(norm):
        return norm  # the file already names the work with a number ("Caprice No. 12")
    # The file title is just a generic word with no number — keep the collection name.
    return coll or norm


def compose_title(
    base: str | None,
    *,
    opus: object = None,
    number: object = None,
    movement_number: object = None,
    movement_name: str | None = None,
) -> str:
    """Assemble a title from structured metadata, then normalise it.

    Appends a work ``number`` (as "No. N") and ``opus`` ("Op. N") when the base
    doesn't already carry them, and a ``movement_name``/``movement_number`` as a
    ": …" suffix — so a sparse "24 Caprices" + movement 24 becomes a findable
    "24 Caprices, Op. 1: No. 24".
    """
    title = _WS_RE.sub(" ", (base or "").strip())
    num = _digits(number)
    if num and not _has_number(title):
        title = f"{title} No. {num}".strip()
    op = _digits(opus)
    if op and "op" not in title.lower():
        title = f"{title}, Op. {op}".strip(" ,")
    mv = (movement_name or "").strip()
    if mv and not _FILENAME_RE.search(mv) and mv.lower() not in title.lower():
        title = f"{title}: {mv}" if title else mv
    elif not mv:
        mvn = _digits(movement_number)
        if mvn and not _has_number(title):
            title = f"{title}: No. {mvn}" if title else f"No. {mvn}"
    return normalize_title(title)
