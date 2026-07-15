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
  onto a recognised 1-10 grade; Developer A calibrates the boundaries against
  published RCM / ABRSM / Suzuki graded repertoire (the precision step). The
  algorithm then extends that same official scale to every piece that has no
  published grade.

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

SCORER_VERSION = 1  # bump when features/weights change so a rebuild is detectable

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


def _features(score) -> dict | None:
    from music21 import chord as m21chord, note as m21note, tempo as m21tempo

    notes = list(score.recurse().notes)  # Note + Chord
    n_events = len(notes)
    if n_events == 0:
        return None
    bpm = None
    for m in score.recurse().getElementsByClass(m21tempo.MetronomeMark):
        if m.number:
            bpm = float(m.number)
            break
    bpm = bpm or 100.0
    qls = [float(n.quarterLength) for n in notes if n.quarterLength]
    shortest = min(qls) if qls else 1.0
    total_ql = sum(qls) or 1.0
    notes_per_sec = (n_events / total_ql) * (bpm / 60.0)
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
    orn = 0
    for n in notes:
        orn += len(getattr(n, "expressions", ()) or ())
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
    endur = 100 * _clip(math.log10(max(f["measures"], 1)) / 2.2)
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


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ensure_table(conn: sqlite3.Connection) -> None:
    conn.execute(_TABLE)
    conn.commit()


def store(conn: sqlite3.Connection, uid: str, r: DifficultyResult) -> None:
    ensure_table(conn)
    conn.execute(
        "INSERT INTO score_difficulty "
        "(uid, difficulty, grade, tier, sub_level, label, subscores, version, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?) "
        "ON CONFLICT(uid) DO UPDATE SET difficulty=excluded.difficulty, grade=excluded.grade, "
        "tier=excluded.tier, sub_level=excluded.sub_level, label=excluded.label, "
        "subscores=excluded.subscores, version=excluded.version, updated_at=excluded.updated_at",
        (uid, r.difficulty, r.grade, r.tier, r.sub_level, r.label,
         json.dumps(r.subscores), r.version, _now()),
    )
    conn.commit()


def get(conn: sqlite3.Connection, uid: str) -> dict | None:
    try:
        row = conn.execute(
            "SELECT difficulty, grade, tier, sub_level, label, subscores, version "
            "FROM score_difficulty WHERE uid = ?", (uid,)).fetchone()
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
            f"SELECT uid, difficulty, grade, tier, sub_level, label, subscores, version "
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


def _backfill(limit: int | None, only_missing: bool) -> None:
    from . import catalog
    from .providers import get_provider

    conn = catalog.connect()
    ensure_table(conn)
    done = have = skip = fail = 0
    rows = conn.execute(
        "SELECT uid, source, ext_id FROM scores ORDER BY rowid"
    ).fetchall()
    for row in rows:
        uid, source, ext_id = row["uid"], row["source"], row["ext_id"]
        if only_missing and get(conn, uid) is not None:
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
    print(f"backfill: scored={done} already={have} no-xml={skip} unparsable={fail}")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Difficulty scorer / backfill")
    ap.add_argument("--backfill", action="store_true", help="score existing catalog rows")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--all", action="store_true", help="re-score even rows already scored")
    ap.add_argument("--file", help="score a single MusicXML file and print the result")
    args = ap.parse_args(argv)
    if args.file:
        res = analyze_musicxml(args.file)
        print(json.dumps(res.to_row(), indent=2) if res else "no notes / unparsable")
    elif args.backfill:
        _backfill(args.limit, only_missing=not args.all)
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
