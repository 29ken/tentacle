"""Algorithmic difficulty rating for a score (violin-first), with named banding.

Every piece — the bundled repertoire, the PDMX bulk import, and each individual
user upload — gets a difficulty computed from its notation, so the Student Model's
difficulty-aware estimator and the "what should I play next" recommender have a real
curriculum ladder to reason over (see the 2026-07-14 audit: the skill EWMA had no
difficulty term, so an easy piece and a hard piece moved it identically).

Design:

* **Deterministic + interpretable.** Features are read straight off the notation via
  music21 (no training data), rolled into per-dimension sub-scores (left_hand /
  speed / double_stops / rhythm / ornaments / endurance), then a weighted 0-100
  ``difficulty``. The per-skill sub-scores are the point — a piece can be
  "Intermediate overall, Advanced for double-stops", which is what lets the model
  reason per skill.
* **Stored, not searched.** Difficulty is derived metadata (with rich sub-scores),
  not full-text — so it lives in a **sidecar ``score_difficulty`` table** keyed by
  the catalog ``uid``, NOT in the FTS5 ``scores`` table (adding an FTS column forces
  a full re-ingest of ~227k rows). Joined by uid at read time.
* **Named banding for humans, number for the engine.** The UI shows a tier
  (Beginner / Intermediate / Advanced / Professional) and sub-level (Early / Mid /
  Late); the estimator/recommender consume the continuous 0-100 + grade. Same
  vocabulary is meant to be reused for the student's own skill level, so "is this
  piece right for me?" reads at a glance.
* **Calibratable to an official scale.** ``GRADE_BOUNDARIES`` maps the raw 0-100
  onto a recognised 1-10 grade. The boundaries are fitted against published RCM /
  ABRSM / Suzuki repertoire by ``calibrate.py`` — see it for the procedure and for
  why ±1 grade is the honest target. THE SHIPPED BOUNDARIES ARE NOT YET FITTED to a
  real syllabus; they are the original hand-seeded defaults. The algorithm then
  extends whatever scale they encode to every piece that has no published grade.
* **Honest about where a rating came from.** Every stored rating carries a
  ``provenance``: an estimate read off the notation, a published syllabus grade, or
  a hand-set override — and a re-score never overwrites the latter two.

How difficulty is known for a piece, in descending order of trust: a published
grade (``set_human_grade`` with ``PROV_SYLLABUS``) > a hand override > this
scorer's estimate. A fourth layer — what real players actually score on the piece,
which beats notation analysis once there is enough play data — is deliberately not
here yet; it needs volume the pilot has still to produce.

CLI: ``python -m app.library.difficulty --backfill`` scores existing catalog rows.
"""
from __future__ import annotations

import argparse
import json
import math
import sqlite3
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone

SCORER_VERSION = 2  # bump when features/weights change so a rebuild is detectable

# Violin reference pitches (MIDI): open strings G3=55 D4=62 A4=69 E5=76. First
# position on the E string tops out around B5 (MIDI 83); above that = shifting.
_OPEN_E = 76
_POS1_TOP = 83
_HIGH_REG = 83


def _clip(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


# ---------------------------------------------------------------------------
# Banding — calibrate GRADE_BOUNDARIES to official graded repertoire (Dev A)
# ---------------------------------------------------------------------------

# Difficulty (0-100) thresholds for grades 2..10: difficulty >= GRADE_BOUNDARIES[i]
# earns grade (i + 2). Nine numbers -> ten grades. DEFAULTS ONLY — these are the one
# place to calibrate against published RCM/ABRSM/Suzuki lists; changing them re-bands
# every piece without recomputing features. Rough anchor mapping used to seed them:
# Twinkle ~Beginner, a school étude ~Intermediate, a Kreutzer étude ~early-Advanced,
# a solo Bach sonata / concerto ~Professional.
GRADE_BOUNDARIES: list[float] = [8, 15, 22, 30, 38, 46, 56, 68, 80]

# Grade 1-10 -> (tier, sub-level). 3 tiers x 3 sub-levels + a Professional cap, so the
# top doesn't saturate (a Kreutzer étude and a Paganini caprice must not share a band).
# Reuse these labels for the student's skill level too.
_TIERS = [
    (1, "Beginner", "Early"), (2, "Beginner", "Mid"), (3, "Beginner", "Late"),
    (4, "Intermediate", "Early"), (5, "Intermediate", "Mid"), (6, "Intermediate", "Late"),
    (7, "Advanced", "Early"), (8, "Advanced", "Mid"), (9, "Advanced", "Late"),
    (10, "Professional", ""),
]


def grade_of(difficulty: float) -> int:
    """Map a 0-100 difficulty to a 1-10 grade via GRADE_BOUNDARIES."""
    g = 1
    for b in GRADE_BOUNDARIES:
        if difficulty >= b:
            g += 1
        else:
            break
    return min(10, g)


def band_of(grade: int) -> tuple[str, str]:
    """(tier, sub_level) for a 1-10 grade. sub_level is "" for Professional."""
    grade = min(10, max(1, int(grade)))
    _, tier, sub = _TIERS[grade - 1]
    return tier, sub


def label_of(tier: str, sub_level: str) -> str:
    """Human label, e.g. 'Late Intermediate' or 'Professional'."""
    return f"{sub_level} {tier}".strip()


# ---------------------------------------------------------------------------
# Result
# ---------------------------------------------------------------------------


@dataclass
class DifficultyResult:
    difficulty: int                  # 0-100, engine-facing
    grade: int                       # 1-10 (calibratable to RCM/ABRSM)
    tier: str                        # Beginner | Intermediate | Advanced | Professional
    sub_level: str                   # Early | Mid | Late | "" (Professional)
    label: str                       # "Late Intermediate", "Professional", …
    subscores: dict = field(default_factory=dict)  # per-skill 0-100 (the point)
    features: dict = field(default_factory=dict)    # raw features (debug/calibration)
    version: int = SCORER_VERSION

    def to_row(self) -> dict:
        return {
            "difficulty": self.difficulty, "grade": self.grade, "tier": self.tier,
            "sub_level": self.sub_level, "label": self.label,
            "subscores": self.subscores, "version": self.version,
        }


# ---------------------------------------------------------------------------
# Feature extraction + scoring
# ---------------------------------------------------------------------------


# Instrument names that mean "a part a player of a bowed string instrument reads".
# Matched case-insensitively as substrings against the part's instrument and its
# printed name, violin first — this app is violin-first, and on a quartet the
# question a violinist is asking is how hard the FIRST VIOLIN part is.
_SOLO_PART_HINTS = ("violin", "violino", "viola", "cello", "violoncello", "fiddle")


def _part_pitch_median(part) -> float:
    """Median sounding pitch of a part — how the melody line is identified when no
    instrument name says which part a soloist would read."""
    from music21 import chord as m21chord, note as m21note

    midis: list[int] = []
    for n in part.recurse().notes:
        if isinstance(n, m21chord.Chord):
            midis.append(max(p.midi for p in n.pitches))
        elif isinstance(n, m21note.Note):
            midis.append(n.pitch.midi)
    if not midis:
        return -1.0
    midis.sort()
    return float(midis[len(midis) // 2])


def pick_part(score):
    """The part to rate, for a score that has several.

    Rating the merged texture is the wrong answer and was the old behaviour: a
    string quartet came out as the average of four different players' jobs (Mozart
    K155 rated 55 whole, while its first violin part alone rates 59 and its cello
    33), and a violin sonata's difficulty was inflated by the pianist's notes —
    every chord in the piano part counted as a double stop the violinist has to
    play. A player reads ONE part, so that is what gets scored.

    Order of preference: a part whose instrument or printed name says it is a bowed
    string (violin before viola before cello), else the highest-pitched part, which
    on nearly all notation is the melody. Returns the score unchanged when it has no
    parts (a flat single-line stream) or only one.
    """
    parts = [p for p in getattr(score, "parts", []) or [] if list(p.recurse().notes)]
    if len(parts) <= 1:
        return parts[0] if parts else score

    def named(part) -> str:
        bits = [part.partName or ""]
        try:
            inst = part.getInstrument(returnDefault=False)
            if inst is not None:
                bits += [inst.instrumentName or "", inst.partName or ""]
        except Exception:  # noqa: BLE001 - metadata is optional and often absent
            pass
        return " ".join(bits).lower()

    for hint in _SOLO_PART_HINTS:
        for part in parts:
            if hint in named(part):
                return part
    return max(parts, key=_part_pitch_median)


def _features(score) -> dict | None:
    from music21 import chord as m21chord, note as m21note, tempo as m21tempo

    # Tempo can be marked on the score rather than the part, so read it before
    # narrowing (a part-only search would miss it and fall back to 100).
    score_bpm = None
    for m in score.recurse().getElementsByClass(m21tempo.MetronomeMark):
        if m.number:
            score_bpm = float(m.number)
            break

    part = pick_part(score)
    part_name = getattr(part, "partName", None)
    n_parts = len([p for p in getattr(score, "parts", []) or [] if list(p.recurse().notes)])
    score = part

    notes = list(score.recurse().notes)  # Note + Chord
    n_events = len(notes)
    if n_events == 0:
        return None
    bpm = score_bpm or 100.0
    qls = [float(n.quarterLength) for n in notes if n.quarterLength]
    shortest = min(qls) if qls else 1.0
    total_ql = sum(qls) or 1.0
    notes_per_sec = (n_events / total_ql) * (bpm / 60.0)
    # How long the player is actually playing, in minutes. THE endurance measure:
    # the old one counted measures, which is not a length at all — 32 notes of
    # thirty-seconds occupy one measure and 32 half notes occupy sixteen, so a
    # blistering passage scored as LESS tiring than a slow one, and on a quartet the
    # count was multiplied by the number of parts. Uses the part's own timeline
    # (rests included — the player is still standing there) with a fallback to the
    # sounding total for a flat stream that carries no duration.
    try:
        span_ql = float(score.duration.quarterLength) or total_ql
    except Exception:  # noqa: BLE001 - some streams have no resolvable duration
        span_ql = total_ql
    play_minutes = (span_ql / max(bpm, 1.0)) if bpm else span_ql / 100.0
    tuplet = sum(1 for n in notes if n.duration.tuplets)
    dotted = sum(1 for n in notes if n.duration.dots)
    distinct_durs = len({round(q, 3) for q in qls})
    midis: list[int] = []
    for n in notes:
        if isinstance(n, m21chord.Chord):
            midis.extend(p.midi for p in n.pitches)
        elif isinstance(n, m21note.Note):
            midis.append(n.pitch.midi)
    pmax = max(midis) if midis else _OPEN_E
    pmin = min(midis) if midis else _OPEN_E
    high_reg = sum(1 for m in midis if m > _HIGH_REG) / max(1, len(midis))
    est_position = 1 + max(0.0, (pmax - _POS1_TOP)) / 2.5
    acc = 0
    for n in notes:
        ps = n.pitches if isinstance(n, m21chord.Chord) else (
            [n.pitch] if isinstance(n, m21note.Note) else [])
        acc += sum(1 for p in ps if p.accidental is not None)
    acc_ratio = acc / max(1, len(midis))
    ks = score.recurse().getElementsByClass("KeySignature")
    key_sf = abs(ks[0].sharps) if ks else 0
    chords = [n for n in notes if isinstance(n, m21chord.Chord)]
    ds_ratio = len(chords) / n_events
    chord_max = max((len(c.pitches) for c in chords), default=1)
    tops: list[int] = []
    for n in notes:
        if isinstance(n, m21chord.Chord):
            tops.append(max(p.midi for p in n.pitches))
        elif isinstance(n, m21note.Note):
            tops.append(n.pitch.midi)
    leaps = sum(1 for a, b in zip(tops, tops[1:]) if abs(b - a) > 7)
    leap_ratio = leaps / max(1, len(tops) - 1)
    # Ornaments the LEFT HAND has to execute — trills, mordents, turns, grace
    # notes. Deliberately not "anything in .expressions": that counted every
    # fermata and text marking, which pinned a plain Bach chorale line at a
    # saturated ornament score for holding its phrase ends.
    from music21 import expressions as m21expressions

    orn = 0
    for n in notes:
        orn += sum(
            1
            for e in (getattr(n, "expressions", ()) or ())
            if isinstance(e, m21expressions.Ornament)
        )
        if getattr(n, "duration", None) is not None and n.duration.isGrace:
            orn += 1
    orn_ratio = orn / n_events
    measures = len(score.recurse().getElementsByClass("Measure")) or max(1, int(total_ql / 4))
    return dict(
        n_events=n_events, bpm=round(bpm, 1), notes_per_sec=round(notes_per_sec, 2),
        shortest=shortest, tuplet=tuplet, dotted=dotted, distinct_durs=distinct_durs,
        pmax=pmax, pmin=pmin, rng=pmax - pmin, high_reg=round(high_reg, 3),
        est_position=round(est_position, 1), acc_ratio=round(acc_ratio, 3), key_sf=key_sf,
        ds_ratio=round(ds_ratio, 3), chord_max=chord_max, leap_ratio=round(leap_ratio, 3),
        orn_ratio=round(orn_ratio, 3), measures=measures,
        play_minutes=round(play_minutes, 2),
        # Which part was rated, so a surprising number can be traced to the right
        # staff rather than guessed at.
        part_name=part_name, n_parts=n_parts,
    )


def _subscores(f: dict) -> dict:
    n = max(1, f["n_events"])
    speed = 100 * _clip(0.55 * _clip(f["notes_per_sec"] / 9.0)
                        + 0.45 * _clip(-math.log2(max(f["shortest"], 0.0625)) / 4.0))
    rhythm = 100 * _clip(0.4 * _clip(f["tuplet"] / n * 6) + 0.3 * _clip(f["dotted"] / n * 4)
                         + 0.3 * _clip((f["distinct_durs"] - 2) / 6.0))
    left = 100 * _clip(0.32 * _clip(f["high_reg"] * 2.5) + 0.22 * _clip((f["est_position"] - 1) / 6.0)
                       + 0.14 * _clip(f["rng"] / 36.0) + 0.16 * _clip(f["acc_ratio"] * 3)
                       + 0.06 * _clip(f["key_sf"] / 7.0) + 0.10 * _clip(f["leap_ratio"] * 3))
    poly = 100 * _clip(0.7 * _clip(f["ds_ratio"] * 3) + 0.3 * _clip((f["chord_max"] - 1) / 3.0))
    orn = 100 * _clip(f["orn_ratio"] * 8)
    # Endurance from PLAYING TIME, log-scaled: ~1 min reads low, ~12 min saturates.
    # (See the play_minutes note in _features for why measure counting was wrong.)
    endur = 100 * _clip(math.log10(1 + max(f.get("play_minutes", 0.0), 0.0)) / math.log10(13))
    return {"left_hand": round(left), "speed": round(speed), "double_stops": round(poly),
            "rhythm": round(rhythm), "ornaments": round(orn), "endurance": round(endur)}


_WEIGHTS = {"left_hand": 0.30, "speed": 0.24, "double_stops": 0.16, "rhythm": 0.16,
            "ornaments": 0.06, "endurance": 0.08}


def _overall(sub: dict) -> int:
    raw = sum(sub[k] * w for k, w in _WEIGHTS.items())
    return round(_clip(raw / 78.0) * 100)  # mild expansion so the range spreads 0-100


def analyze(score) -> DifficultyResult | None:
    """Score an already-parsed music21 stream. Handles an Opus (multi-score file) by
    scoring its first score. Returns None if there is nothing to grade."""
    if score is None:
        return None
    if score.__class__.__name__ == "Opus":  # a file holding several scores
        scores = score.scores
        if not scores:
            return None
        score = scores[0]
    f = _features(score)
    if not f:
        return None
    sub = _subscores(f)
    d = _overall(sub)
    g = grade_of(d)
    tier, sub_level = band_of(g)
    return DifficultyResult(difficulty=d, grade=g, tier=tier, sub_level=sub_level,
                            label=label_of(tier, sub_level), subscores=sub, features=f)


def analyze_musicxml(source: str | bytes) -> DifficultyResult | None:
    """Score a MusicXML file path or raw MusicXML string/bytes. Never raises — a
    parse failure returns None so it can't break an ingest/import."""
    try:
        from music21 import converter
        score = converter.parse(source)
        return analyze(score)
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Sidecar storage (keyed by catalog uid) — never touches the FTS `scores` table
# ---------------------------------------------------------------------------

_TABLE = """
CREATE TABLE IF NOT EXISTS score_difficulty (
    uid         TEXT PRIMARY KEY,
    difficulty  INTEGER NOT NULL,
    grade       INTEGER NOT NULL,
    tier        TEXT NOT NULL,
    sub_level   TEXT NOT NULL,
    label       TEXT NOT NULL,
    subscores   TEXT NOT NULL,       -- JSON per-skill sub-scores
    version     INTEGER NOT NULL,
    updated_at  TEXT NOT NULL
)
"""

# Where a rating came from. Surfaced to the UI because "grade 4 (RCM)" and "grade 4
# (estimated)" are different claims, and a teacher setting homework is entitled to
# know which one they are reading.
PROV_ALGORITHM = "algorithm"   # the scorer read the notation
PROV_SYLLABUS = "syllabus"     # a published grade (RCM/ABRSM/Suzuki) — ground truth
PROV_OVERRIDE = "override"     # set by hand for this catalog
_HUMAN_PROV = (PROV_SYLLABUS, PROV_OVERRIDE)


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ensure_table(conn: sqlite3.Connection) -> None:
    conn.execute(_TABLE)
    # Added after the table shipped; ALTER rather than a version bump so existing
    # ratings survive (re-scoring 250k pieces to gain a label would be absurd).
    cols = {r[1] for r in conn.execute("PRAGMA table_info(score_difficulty)")}
    if "provenance" not in cols:
        conn.execute(
            f"ALTER TABLE score_difficulty ADD COLUMN provenance TEXT NOT NULL "
            f"DEFAULT '{PROV_ALGORITHM}'"
        )
    if "note" not in cols:
        conn.execute("ALTER TABLE score_difficulty ADD COLUMN note TEXT")
    conn.commit()


def store(conn: sqlite3.Connection, uid: str, r: DifficultyResult) -> bool:
    """Store an ALGORITHMIC rating. Returns False (changing nothing) when a human
    grade is already on file: a backfill or a re-score must never quietly overwrite
    a published or hand-set grade — that is the whole value of recording provenance.
    Use `set_human_grade` to replace one deliberately."""
    ensure_table(conn)
    row = conn.execute(
        "SELECT provenance FROM score_difficulty WHERE uid = ?", (uid,)
    ).fetchone()
    if row is not None and row["provenance"] in _HUMAN_PROV:
        return False
    conn.execute(
        "INSERT INTO score_difficulty "
        "(uid, difficulty, grade, tier, sub_level, label, subscores, version, updated_at, "
        " provenance) "
        "VALUES (?,?,?,?,?,?,?,?,?,?) "
        "ON CONFLICT(uid) DO UPDATE SET difficulty=excluded.difficulty, grade=excluded.grade, "
        "tier=excluded.tier, sub_level=excluded.sub_level, label=excluded.label, "
        "subscores=excluded.subscores, version=excluded.version, updated_at=excluded.updated_at, "
        "provenance=excluded.provenance",
        (uid, r.difficulty, r.grade, r.tier, r.sub_level, r.label,
         json.dumps(r.subscores), r.version, _now(), PROV_ALGORITHM),
    )
    conn.commit()
    return True


def set_human_grade(
    conn: sqlite3.Connection,
    uid: str,
    grade: int,
    provenance: str = PROV_OVERRIDE,
    note: str | None = None,
) -> None:
    """Pin a piece's grade by hand (a published syllabus grade, or a judgement call
    on a piece the engine reads badly). Keeps whatever subscores are already on file
    — they still describe the notation truthfully; it is only the banding being
    corrected — and re-scores never overwrite it (see `store`)."""
    ensure_table(conn)
    grade = max(1, min(10, int(grade)))
    tier, sub_level = band_of(grade)
    existing = conn.execute(
        "SELECT difficulty, subscores FROM score_difficulty WHERE uid = ?", (uid,)
    ).fetchone()
    # No engine reading yet: park the difficulty mid-band so ordering stays sane.
    mid = GRADE_BOUNDARIES[grade - 2] if 2 <= grade <= 10 else 0
    conn.execute(
        "INSERT INTO score_difficulty "
        "(uid, difficulty, grade, tier, sub_level, label, subscores, version, updated_at, "
        " provenance, note) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?) "
        "ON CONFLICT(uid) DO UPDATE SET grade=excluded.grade, tier=excluded.tier, "
        "sub_level=excluded.sub_level, label=excluded.label, updated_at=excluded.updated_at, "
        "provenance=excluded.provenance, note=excluded.note",
        (uid, int(existing["difficulty"]) if existing else mid, grade, tier, sub_level,
         label_of(tier, sub_level), existing["subscores"] if existing else "{}",
         SCORER_VERSION, _now(), provenance, note),
    )
    conn.commit()


def get(conn: sqlite3.Connection, uid: str) -> dict | None:
    try:
        row = conn.execute(
            "SELECT difficulty, grade, tier, sub_level, label, subscores, version, "
            "COALESCE(provenance, ?) AS provenance "
            "FROM score_difficulty WHERE uid = ?", (PROV_ALGORITHM, uid)).fetchone()
    except sqlite3.OperationalError:
        return None  # table not created yet
    if not row:
        return None
    d = dict(row)
    try:
        d["subscores"] = json.loads(d["subscores"])
    except (TypeError, ValueError):
        d["subscores"] = {}
    return d


def get_many(conn: sqlite3.Connection, uids: list[str]) -> dict[str, dict]:
    """Batch lookup (avoids N+1 when enriching a page of search results)."""
    if not uids:
        return {}
    out: dict[str, dict] = {}
    q = ",".join("?" for _ in uids)
    try:
        rows = conn.execute(
            f"SELECT uid, difficulty, grade, tier, sub_level, label, subscores, version, "
            f"COALESCE(provenance, '{PROV_ALGORITHM}') AS provenance "
            f"FROM score_difficulty WHERE uid IN ({q})", list(uids)).fetchall()
    except sqlite3.OperationalError:
        return {}
    for row in rows:
        d = dict(row)
        try:
            d["subscores"] = json.loads(d["subscores"])
        except (TypeError, ValueError):
            d["subscores"] = {}
        out[d.pop("uid")] = d
    return out


# ---------------------------------------------------------------------------
# Backfill CLI: score existing catalog rows that have a readable MusicXML
# ---------------------------------------------------------------------------


def _backfill(limit: int | None, only_missing: bool, stale_only: bool = False) -> None:
    from . import catalog
    from .providers import get_provider

    conn = catalog.connect()
    ensure_table(conn)
    done = have = skip = fail = kept = 0
    rows = conn.execute(
        "SELECT uid, source, ext_id FROM scores ORDER BY rowid"
    ).fetchall()
    for row in rows:
        uid, source, ext_id = row["uid"], row["source"], row["ext_id"]
        existing = get(conn, uid)
        # A human grade is never re-scored — `store` would refuse anyway, but
        # skipping here avoids fetching and parsing the score for nothing.
        if existing is not None and existing.get("provenance") in _HUMAN_PROV:
            kept += 1
            continue
        if stale_only and existing is not None and existing.get("version") == SCORER_VERSION:
            have += 1
            continue
        if only_missing and existing is not None:
            have += 1
            continue
        try:
            provider = get_provider(source)
            xml = provider.musicxml(ext_id) if provider else None
        except Exception:
            xml = None
        if not xml:
            skip += 1
            continue
        res = analyze_musicxml(xml)
        if not res:
            fail += 1
            continue
        store(conn, uid, res)
        done += 1
        if done % 200 == 0:
            print(f"  … {done} scored", file=sys.stderr)
        if limit and done >= limit:
            break
    print(
        f"backfill: scored={done} already={have} human-graded={kept} "
        f"no-xml={skip} unparsable={fail}"
    )


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Difficulty scorer / backfill")
    ap.add_argument("--backfill", action="store_true", help="score existing catalog rows")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--all", action="store_true", help="re-score even rows already scored")
    ap.add_argument(
        "--stale", action="store_true",
        help=f"re-score only rows scored by an older engine (current v{SCORER_VERSION}) — "
             "what to run after a SCORER_VERSION bump",
    )
    ap.add_argument("--file", help="score a single MusicXML file and print the result")
    args = ap.parse_args(argv)
    if args.file:
        res = analyze_musicxml(args.file)
        print(json.dumps(res.to_row(), indent=2) if res else "no notes / unparsable")
    elif args.backfill:
        _backfill(args.limit, only_missing=not (args.all or args.stale), stale_only=args.stale)
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
