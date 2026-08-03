"""Cluster separately-uploaded files into the multi-movement work they belong to.

``movements.py`` solves the *inverse* problem: ONE file holding a whole partita,
split into its dances. This module handles what a crowd-sourced corpus actually
ships — the **same work arriving as N independent uploads**, one per movement,
every row carrying the collection's title and nothing to tell them apart:

    24 Caprices for Solo Violin Op. 1 | Niccolò Paganini | n=2158
    24 Caprices for Solo Violin Op. 1 | Niccolò Paganini | n=954
    …                                                    (×10, byte-identical)

Measured on the deployed PDMX catalog, 1,317 of 9,956 rows (13.2%) sit in an
exact title+composer collision cluster, while only 35 are true duplicates — so
these really are distinct movements wearing one name, not redundancy.

The catalog already has the columns to fix it (``work_uid`` + ``movement_number``)
and the client already collapses on them (``groupMovements.ts``). They were only
ever populated by the intra-file splitter, so inter-file sets stayed scattered.

Three steps, in order of how much we trust the evidence:

1. **Candidate clusters** — rows that *could* be one work, keyed on a catalogue
   number (``BWV 1004``, ``Z. 626``) or on composer + opus + set title.
2. **Movement recovery** — the index is usually NOT in the catalog title; it is in
   the file's ``<credit-words>``. Header fields lie (one Bartók set repeats the
   stale ``<work-title>Quasi adagio`` across three different pieces), so credits
   are read first and the header only as a fallback.
3. **Commit, conservatively** — a cluster is only grouped when ≥2 members resolve
   to *distinct* numbers. Otherwise its rows are left exactly as they were, so the
   UI never renders a card full of "Movement ?".

Everything here is a pure function over strings; the caller supplies the MusicXML.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

from .titles import normalize_title

# --- Composer identity -------------------------------------------------------
#
# The composer column is dirty in ways that all defeat plain string equality:
#
#   "Niccolo Paganini (1782-1840)"        life dates
#   "Jean-Baptiste Duvernoy c. 1802 …"    unparenthesised dates
#   "Franz Liszt."                        trailing punctuation
#   "Niccolò PaganiniArr. Henry Miller"   role glued on with NO separator
#   "béla bartókrevised and arranged"     same, lowercased by the source
#   "Niccolò Paganini / Franz Liszt"      two creators
#
# The glued cases are why we cut on a *role marker* found anywhere in the string
# rather than splitting on punctuation — there is no punctuation to split on.

_ROLE_MARKERS = (
    "arr.", "arr ", "arranged", "arrangement", "arranger",
    "revised", "transcri",  # transcribed / transcripted / transcription
    "original composer", "realizations by", "realized by",
    "edited", "editor", "adapted", "adaptation",
    "composed by", "music by", "words by", "lyrics",
    "performed by", "uploaded by",
)

_CREATOR_SPLIT_RE = re.compile(r"\s*[/;&]\s*|\s+&\s+")
_PAREN_RE = re.compile(r"\([^)]*\)")
# Life dates, in every shape the corpus actually stores them: "(1782-1840)",
# "c. 1802 – c. 1880", and — where the ingest dropped the dash — the bare pair
# "c. 1802 c. 1880". No composer name contains a 15xx–19xx year, so every such
# token is stripped wherever it sits, not just at the end.
_YEAR_RE = re.compile(r"\bc?\.?\s*1[5-9][0-9]{2}\b")
_ACCENTS = str.maketrans(
    "àáâäãåèéêëìíîïòóôöõùúûüçñß", "aaaaaaeeeeiiiiooooouuuucns"
)


def _fold(s: str) -> str:
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return s.lower().translate(_ACCENTS)


def canonical_composer(raw: str | None) -> str:
    """A comparable identity key for a composer string.

    Cuts arranger/editor credits (even when glued on with no separator), drops
    life dates, folds accents and reorders "Last, First". Returns "" when the
    field is empty — callers must treat "" as *unknown*, never as a match.

        >>> canonical_composer("Niccolò PaganiniArr. Henry Miller")
        'niccolo paganini'
        >>> canonical_composer("Bartók, Béla")
        'bela bartok'
    """
    if not raw:
        return ""
    s = _fold(str(raw).strip())
    # A role marker means everything from there on describes a *different* person.
    cut = len(s)
    for marker in _ROLE_MARKERS:
        i = s.find(marker)
        if i > 0:  # i == 0 would leave nothing behind
            cut = min(cut, i)
    s = s[:cut]
    s = _CREATOR_SPLIT_RE.split(s)[0]  # primary creator only
    s = _PAREN_RE.sub(" ", s)
    s = _YEAR_RE.sub(" ", s)
    s = re.sub(r"[^\w\s,.-]", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" .,-")
    if "," in s:  # "bartok, bela" -> "bela bartok"
        last, _, first = s.partition(",")
        if first.strip():
            s = f"{first.strip()} {last.strip()}"
    return re.sub(r"\s+", " ", s).strip()


# --- Work identity -----------------------------------------------------------
#
# Two tiers of grouping key, because they carry very different confidence:
#
#   Catalogue numbers are globally unique — there is exactly one BWV 1004, so two
#   rows sharing it are the same work no matter how their composer is spelled.
#   That rescues sets whose composer field disagrees with itself, e.g. the Liszt
#   "S.141" rows filed under "Niccolò Paganini / Franz Liszt" and "Franz Liszt.".
#
#   An opus number is NOT unique — every composer has an Op. 1 — so it only keys a
#   work together WITH the composer.

_DISTINCTIVE_CAT = (
    "bwv", "hwv", "twv", "rv", "woo", "hob", "sz", "wq", "bb", "kv",
    "z", "s", "ms", "d", "k", "p", "l", "anh",
)
_CAT_RE = re.compile(
    rf"\b({'|'.join(sorted(_DISTINCTIVE_CAT, key=len, reverse=True))})\.?\s*0*(\d+)\b",
    re.IGNORECASE,
)
# Single-letter catalogue sigla are only trustworthy WITH a separating dot
# ("S.141", "K. 550") — a bare "S 141" is more likely prose.
_NEEDS_DOT = {"z", "s", "d", "k", "p", "l"}
_OP_RE = re.compile(r"\bop(?:us)?\.?\s*0*(\d+)", re.IGNORECASE)
_NO_RE = re.compile(r"\bno\.?\s*0*(\d+)\b", re.IGNORECASE)

# A title only names a *set* if it says so: a leading count ("24 Caprices"), or a
# pluralised form ("Preludes", "Elementary Studies"). Without one of these a
# shared title is more likely two uploads of the same single piece.
_SET_WORDS = (
    "caprices", "preludes", "etudes", "études", "studies", "lessons", "sonatas",
    "inventions", "variations", "nocturnes", "waltzes", "mazurkas", "dances",
    "pieces", "songs", "impromptus", "bagatelles", "sketches", "exercises",
    "miniatures", "romances", "intermezzi", "ecossaises", "polonaises",
    "symphonies", "concertos", "quartets", "suites", "partitas", "fugues",
    "canons", "arias", "chorales", "movements", "duets", "trios",
)
_COUNT_PREFIX_RE = re.compile(r"^\s*(\d{1,3})\s+\S")


@dataclass(frozen=True)
class WorkRef:
    """The grouping identity recovered from one row's title + composer."""

    key: str
    """Stable cluster key; rows sharing it are candidates for one work."""
    set_title: str
    """The collection's display title, movement index stripped."""
    number: int | None = None
    """Movement index, when the *title* already carried one."""


def _catalogue_token(title: str) -> str | None:
    for m in _CAT_RE.finditer(title):
        siglum = m.group(1).lower()
        if siglum in _NEEDS_DOT and "." not in m.group(0):
            continue
        return f"{siglum}{int(m.group(2))}"
    return None


def _strip_index(title: str) -> str:
    """The set title: the same string with a trailing movement index removed."""
    s = _NO_RE.sub(" ", title)
    s = re.sub(r"\s{2,}", " ", s)
    return s.strip(" ,:;-–—")


def work_ref(title: str | None, composer: str | None) -> WorkRef | None:
    """The work a row belongs to, or None when it isn't part of a groupable set.

    Returning None is the safe answer and the common one — a standalone piece has
    no set to join.
    """
    if not title:
        return None
    norm = normalize_title(title)
    low = norm.lower()
    comp = canonical_composer(composer)

    number = None
    m = _NO_RE.search(norm)
    if m:
        number = int(m.group(1))

    cat = _catalogue_token(norm)
    if cat:
        # Globally unique -> composer-independent.
        return WorkRef(key=f"cat:{cat}", set_title=_strip_index(norm), number=number)

    if not comp:
        return None  # an unknown composer can't safely key a non-catalogue set

    op = _OP_RE.search(norm)
    if op:
        # A composer's opus number names exactly one work, so it keys on its own —
        # no "does this look like a set?" test needed. ``build_clusters`` still
        # drops singletons, so a lone opus row is never grouped.
        return WorkRef(
            key=f"{comp}|op{int(op.group(1))}",
            set_title=_strip_index(norm),
            number=number,
        )

    # Neither catalogue nor opus: only a title that announces itself as a
    # collection ("24 Caprices", "Preludes") is safe to key on its words alone.
    is_set = any(w in low for w in _SET_WORDS) or bool(_COUNT_PREFIX_RE.match(norm))
    if not is_set:
        return None
    slug = re.sub(r"[^a-z0-9]+", "-", _fold(_strip_index(norm))).strip("-")
    if not slug:
        return None
    return WorkRef(key=f"{comp}|{slug}", set_title=_strip_index(norm), number=number)


# --- Movement recovery from the file ----------------------------------------
#
# The index is usually absent from the catalog title and present in the engraved
# credits. MusicXML credits are positioned text, and engravers size them by role:
# font-size 24 is the title, 14 the subtitle, 12 the composer. Sorting by size
# (then down the page) recovers title-then-subtitle without parsing the layout.

_CREDIT_RE = re.compile(r"<credit-words([^>]*)>(.*?)</credit-words>", re.S | re.I)
_FONT_RE = re.compile(r'font-size="([\d.]+)"')
_DEFY_RE = re.compile(r'default-y="(-?[\d.]+)"')
_TAG_RE = re.compile(r"<[^>]+>")
_HEADER_RE = re.compile(
    r"<(movement-number|movement-title|work-number|work-title)>(.*?)</\1>", re.S | re.I
)
# "05. Bird In Flight", "38-Winter Solstice Song" — a leading index needs trailing
# punctuation, so a count prefix ("24 Caprices") is never mistaken for one.
_LEADING_IDX_RE = re.compile(r"^0*(\d{1,3})\s*[.\-–—):]\s*\S")


def _unescape(s: str) -> str:
    s = _TAG_RE.sub(" ", s)
    for a, b in (("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'),
                 ("&apos;", "'"), ("&#39;", "'")):
        s = s.replace(a, b)
    return re.sub(r"\s+", " ", s).strip()


def credit_texts(xml: str, limit: int = 6) -> list[str]:
    """Credit strings ordered by visual prominence — biggest type first, then top
    of page. The first entries are the title and subtitle."""
    out: list[tuple[float, float, str]] = []
    for attrs, body in _CREDIT_RE.findall(xml):
        text = _unescape(body)
        if not text:
            continue
        fm = _FONT_RE.search(attrs)
        ym = _DEFY_RE.search(attrs)
        out.append((float(fm.group(1)) if fm else 0.0,
                    float(ym.group(1)) if ym else 0.0,
                    text))
    out.sort(key=lambda t: (-t[0], -t[1]))
    seen: set[str] = set()
    texts: list[str] = []
    for _, _, t in out:
        if t.lower() in seen:
            continue
        seen.add(t.lower())
        texts.append(t)
        if len(texts) >= limit:
            break
    return texts


def header_fields(xml: str) -> dict[str, str]:
    """``<work-title>``/``<movement-title>``/… as a dict. Present but often stale —
    one Bartók set repeats ``<work-title>Quasi adagio`` across three pieces — so
    these rank below the engraved credits."""
    return {k.lower(): _unescape(v) for k, v in _HEADER_RE.findall(xml)}


def index_in(text: str | None) -> int | None:
    """The movement index a single string carries, if any.

    Reads "No. 12", a form-plus-number ("Etude 7" via ``normalize_title``) and a
    leading "05." / "38-" index. Never returns the opus: ``Op. 28 No. 12`` -> 12.
    """
    if not text:
        return None
    s = text.strip()
    m = _LEADING_IDX_RE.match(s)
    if m:
        n = int(m.group(1))
        if 0 < n < 200:
            return n
    norm = normalize_title(s)
    # Cut the opus clause so "Op. 60" can never be read as the index.
    norm = _OP_RE.sub(" ", norm)
    m = _NO_RE.search(norm)
    if m:
        n = int(m.group(1))
        if 0 < n < 200:
            return n
    return None


_NOISE_PREFIX_RE = re.compile(
    r"^(arr|arrangement|transcri|edited|copyright|©|www\.|http|score|page|"
    r"piano|violin|flute|guitar|for \w+$|sheet music|musescore)",
    re.IGNORECASE,
)
# Engravers sign their credits — "Bach arr. for solo guitar Dempsey 26/7/11" is an
# arranger's byline, not a movement name. A role word or a date anywhere in the
# string disqualifies it, wherever it sits.
_NOISE_ANYWHERE_RE = re.compile(
    r"\barr\.|\barranged\b|\btranscri|\bcopyright\b|\d{1,2}/\d{1,2}/\d{2}", re.IGNORECASE
)


def movement_name(
    xml: str, *, set_title: str | None = None, composer: str | None = None
) -> str | None:
    """The movement's own name, for a set that numbers nothing.

    Reads the most prominent credit that is neither the collection's title nor the
    composer's name — "Lacrimosa" out of a Requiem sheet whose other credits are
    "Requiem in D minor" and "W. A. Mozart".
    """
    set_low = _fold(normalize_title(set_title or "")).strip()
    comp_low = canonical_composer(composer)
    for text in credit_texts(xml):
        stripped = re.sub(r"\s+", " ", text).strip()
        if not (4 <= len(stripped) <= 80):
            continue
        low = _fold(stripped).strip()
        if _NOISE_PREFIX_RE.match(stripped) or _NOISE_ANYWHERE_RE.search(stripped):
            continue
        if comp_low and (comp_low in low or low in comp_low):
            continue
        if set_low and (low in set_low or set_low in low):
            continue
        # Needs at least two letter-runs, so "a XV" and bare opus fragments fail.
        if len(re.findall(r"[a-z]{2,}", low)) < 1 or not re.search(r"[a-z]{3,}", low):
            continue
        return stripped
    return None


def movement_index(xml: str, *, title: str | None = None) -> int | None:
    """The movement number for one score file, or None if it can't be recovered.

    Order of trust: an explicit ``<movement-number>``, then the engraved credits
    (largest type first), then the remaining header fields, then the catalog title.
    """
    header = header_fields(xml)
    raw = header.get("movement-number", "").strip()
    if raw.isdigit() and 0 < int(raw) < 200:
        return int(raw)
    for text in credit_texts(xml):
        n = index_in(text)
        if n is not None:
            return n
    for field_name in ("movement-title", "work-title", "work-number"):
        n = index_in(header.get(field_name))
        if n is not None:
            return n
    return index_in(title)


# --- Cluster assembly --------------------------------------------------------


@dataclass
class Member:
    """One catalog row inside a candidate cluster."""

    uid: str
    title: str
    number: int | None = None
    name: str | None = None
    """The movement's engraved name, for sets that number nothing (a Requiem's
    "Lacrimosa", a ballet's "Valse"). Only used when no index was recovered."""


@dataclass
class Cluster:
    """A candidate work and the rows that may be its movements."""

    key: str
    set_title: str
    members: list[Member] = field(default_factory=list)

    @property
    def resolved(self) -> list[Member]:
        return [m for m in self.members if m.number is not None]

    def groupable(self) -> bool:
        """Only group when ≥2 members resolved to *distinct* indices.

        This one test rejects every bad cluster the corpus threw at it. Twelve
        uploads of BWV 1068 all resolve to movement 3 — they are twelve copies of
        "Air on the G String", not a suite — and 25 rows of Pachelbel's P.37
        resolve to nothing at all, being arrangements of a single piece. Both stay
        ungrouped, which is the honest answer.
        """
        nums = [m.number for m in self.resolved]
        return len(nums) >= 2 and len(set(nums)) >= 2

    def assignments(self) -> dict[str, tuple[int, str]]:
        """Final ``uid -> (movement_number, title)`` for this cluster, or ``{}``.

        Where two rows claim the same index — rival transcriptions, or one of them
        an arrangement that wandered in (a "Prelude … Op. 28 No. 20" engraved *for
        band* sits in Chopin's piano set) — only the first is placed. The rest keep
        their original rows, because a card cannot show two No. 20s in an order
        that means anything.
        """
        if not self.groupable():
            return {}
        out: dict[str, tuple[int, str]] = {}
        taken: set[int] = set()
        for m in sorted(self.resolved, key=lambda m: m.uid):
            assert m.number is not None
            if m.number in taken:
                continue
            taken.add(m.number)
            out[m.uid] = (m.number, movement_title(self.set_title, m.number, m.title))
        return out

    @property
    def named(self) -> list[Member]:
        return [m for m in self.members if m.number is None and m.name]

    def named_groupable(self) -> bool:
        """Whether this set is grouped by movement *name* instead of index.

        Plenty of collections number nothing: a Requiem's movements are Kyrie and
        Lacrimosa, a ballet's are Valse and Mazurka. Their rows are just as
        scattered, and the names in the credits distinguish them perfectly well —
        so they group on ≥2 distinct names, with no index to sort by.

        Checked only after ``groupable()`` fails, so a set that numbers its
        movements is never grouped by name instead.
        """
        if self.groupable():
            return False
        names = {m.name.strip().lower() for m in self.named if m.name}
        return len(names) >= 2 and len(self.named) >= 2

    def named_assignments(self) -> dict[str, tuple[None, str]]:
        """``uid -> (None, title)`` for a name-grouped set.

        ``movement_number`` stays NULL: inventing an order would be a guess, and
        the client sorts equal numbers stably, so the card lists them in catalog
        order with their real names showing.
        """
        if not self.named_groupable():
            return {}
        base = normalize_title(self.set_title).rstrip(" ,:;-–—")
        out: dict[str, tuple[None, str]] = {}
        seen: set[str] = set()
        for m in sorted(self.named, key=lambda m: m.uid):
            name = (m.name or "").strip()
            low = name.lower()
            if not name or low in seen:
                continue
            seen.add(low)
            title = name if low.startswith(base.lower()) else f"{base}: {name}"
            out[m.uid] = (None, title)
        return out


def build_clusters(rows: list[dict]) -> dict[str, Cluster]:
    """Candidate clusters keyed by work, from catalog rows (``uid``/``title``/
    ``composer``). Singleton clusters are dropped — a set needs two members."""
    clusters: dict[str, Cluster] = {}
    for r in rows:
        ref = work_ref(r.get("title"), r.get("composer"))
        if ref is None:
            continue
        c = clusters.get(ref.key)
        if c is None:
            c = clusters[ref.key] = Cluster(key=ref.key, set_title=ref.set_title)
        c.members.append(
            Member(uid=r["uid"], title=r.get("title") or "", number=ref.number)
        )
    return {k: c for k, c in clusters.items() if len(c.members) > 1}


def work_uid_for(key: str) -> str:
    """A stable ``work_uid`` for a cluster key.

    Prefixed so it can never collide with the intra-file splitter's work_uids,
    which are the parent file's uid.
    """
    import hashlib

    return "work:" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]


def movement_title(set_title: str, number: int, own_title: str | None = None) -> str:
    """The row title to store, so the client can label the movement.

    ``groupMovements.ts`` derives a movement's label by removing the work's shared
    prefix from the row title — identical titles therefore render as "Movement ?".
    Giving each row a "<set>: No. N" suffix is what makes the expanded list read as
    a numbered work. A file whose own title is already distinctive keeps it.
    """
    base = normalize_title(set_title).rstrip(" ,:;-–—")
    own = normalize_title(own_title or "")
    if own and own.lower() != base.lower() and index_in(own) == number:
        return own if own.lower().startswith(base.lower()) else f"{base}: {own}"
    return f"{base}: No. {number}"
