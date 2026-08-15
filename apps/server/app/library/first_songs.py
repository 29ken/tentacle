"""First Songs — the bridge from the foundation ladder into real repertoire.

The foundation ladder ("I've never played before") ends at "Up to the next
string", and until now the catalog offered nothing to step onto: the PDMX corpus
holds almost no material a first-month player can read. These eight public-domain
tunes are that first shelf — all in D major (the beginner violin's home key),
first position, D/A strings (plus one high D on the A string), quarter-and-half
rhythms with a few gentle eighths. Hot Cross Buns comes first on purpose: it is
the very tune the ladder's rung 4 teaches, so the library's first song is one the
player already owns.

The tunes live here as note lists and are MATERIALISED at startup: music21 builds
each one into `_library/firstsongs/` (or $TENTACLE_LIB_FIRSTSONGS_ROOT), the
ordinary folder ingest indexes them as the `firstsongs` source, and each gets a
difficulty rating on the spot — so they surface under the library's Beginner
level filter, sort easiest-first, grade in play-along, and can be attached to a
class assignment like any other catalog piece. `ensure_first_songs()` is
idempotent and versioned: bump VERSION after editing TUNES and the set rebuilds
on the next boot.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

from . import catalog, difficulty, ingest_folder

log = logging.getLogger("tentacle")

SOURCE = "firstsongs"
VERSION = 1

# Durations are in EIGHTHS (quarter=2, dotted quarter=3, half=4, dotted half=6,
# whole=8); a pitch of None is a rest. Order = teaching order, easiest first.
# fmt: off
TUNES: list[dict] = [
    {
        "stem": "01_hot_cross_buns",
        "title": "Hot Cross Buns",
        "composer": "Traditional",
        "meter": "4/4",
        "notes": [
            ("F#4", 2), ("E4", 2), ("D4", 4),
            ("F#4", 2), ("E4", 2), ("D4", 4),
            ("D4", 1), ("D4", 1), ("D4", 1), ("D4", 1),
            ("E4", 1), ("E4", 1), ("E4", 1), ("E4", 1),
            ("F#4", 2), ("E4", 2), ("D4", 4),
        ],
    },
    {
        "stem": "02_mary_had_a_little_lamb",
        "title": "Mary Had a Little Lamb",
        "composer": "Traditional",
        "meter": "4/4",
        "notes": [
            ("F#4", 2), ("E4", 2), ("D4", 2), ("E4", 2),
            ("F#4", 2), ("F#4", 2), ("F#4", 4),
            ("E4", 2), ("E4", 2), ("E4", 4),
            ("F#4", 2), ("A4", 2), ("A4", 4),
            ("F#4", 2), ("E4", 2), ("D4", 2), ("E4", 2),
            ("F#4", 2), ("F#4", 2), ("F#4", 2), ("F#4", 2),
            ("E4", 2), ("E4", 2), ("F#4", 2), ("E4", 2),
            ("D4", 8),
        ],
    },
    {
        "stem": "03_twinkle_twinkle",
        "title": "Twinkle, Twinkle, Little Star",
        "composer": "Traditional",
        "meter": "4/4",
        "notes": [
            ("D4", 2), ("D4", 2), ("A4", 2), ("A4", 2),
            ("B4", 2), ("B4", 2), ("A4", 4),
            ("G4", 2), ("G4", 2), ("F#4", 2), ("F#4", 2),
            ("E4", 2), ("E4", 2), ("D4", 4),
            ("A4", 2), ("A4", 2), ("G4", 2), ("G4", 2),
            ("F#4", 2), ("F#4", 2), ("E4", 4),
            ("A4", 2), ("A4", 2), ("G4", 2), ("G4", 2),
            ("F#4", 2), ("F#4", 2), ("E4", 4),
            ("D4", 2), ("D4", 2), ("A4", 2), ("A4", 2),
            ("B4", 2), ("B4", 2), ("A4", 4),
            ("G4", 2), ("G4", 2), ("F#4", 2), ("F#4", 2),
            ("E4", 2), ("E4", 2), ("D4", 4),
        ],
    },
    {
        "stem": "04_old_macdonald",
        "title": "Old MacDonald Had a Farm",
        "composer": "Traditional",
        "meter": "4/4",
        "notes": [
            ("D4", 2), ("D4", 2), ("D4", 2), ("A4", 2),
            ("B4", 2), ("B4", 2), ("A4", 4),
            ("F#4", 2), ("F#4", 2), ("E4", 2), ("E4", 2),
            ("D4", 6), (None, 2),
            ("D4", 2), ("D4", 2), ("D4", 2), ("A4", 2),
            ("B4", 2), ("B4", 2), ("A4", 4),
            ("F#4", 2), ("F#4", 2), ("E4", 2), ("E4", 2),
            ("D4", 6), (None, 2),
        ],
    },
    {
        "stem": "05_london_bridge",
        "title": "London Bridge",
        "composer": "Traditional",
        "meter": "4/4",
        "notes": [
            ("A4", 3), ("B4", 1), ("A4", 2), ("G4", 2),
            ("F#4", 2), ("G4", 2), ("A4", 4),
            ("E4", 2), ("F#4", 2), ("G4", 4),
            ("F#4", 2), ("G4", 2), ("A4", 4),
            ("A4", 3), ("B4", 1), ("A4", 2), ("G4", 2),
            ("F#4", 2), ("G4", 2), ("A4", 4),
            ("E4", 4), ("A4", 4),
            ("F#4", 2), ("D4", 6),
        ],
    },
    {
        "stem": "06_row_your_boat",
        "title": "Row, Row, Row Your Boat",
        "composer": "Traditional",
        "meter": "6/8",
        "notes": [
            ("D4", 3), ("D4", 3),
            ("D4", 2), ("E4", 1), ("F#4", 3),
            ("F#4", 2), ("E4", 1), ("F#4", 2), ("G4", 1),
            ("A4", 6),
            ("D5", 1), ("D5", 1), ("D5", 1), ("A4", 1), ("A4", 1), ("A4", 1),
            ("F#4", 1), ("F#4", 1), ("F#4", 1), ("D4", 1), ("D4", 1), ("D4", 1),
            ("A4", 2), ("G4", 1), ("F#4", 2), ("E4", 1),
            ("D4", 6),
        ],
    },
    {
        "stem": "07_ode_to_joy",
        "title": "Ode to Joy",
        "composer": "Ludwig van Beethoven",
        "meter": "4/4",
        "notes": [
            ("F#4", 2), ("F#4", 2), ("G4", 2), ("A4", 2),
            ("A4", 2), ("G4", 2), ("F#4", 2), ("E4", 2),
            ("D4", 2), ("D4", 2), ("E4", 2), ("F#4", 2),
            ("F#4", 3), ("E4", 1), ("E4", 4),
            ("F#4", 2), ("F#4", 2), ("G4", 2), ("A4", 2),
            ("A4", 2), ("G4", 2), ("F#4", 2), ("E4", 2),
            ("D4", 2), ("D4", 2), ("E4", 2), ("F#4", 2),
            ("E4", 3), ("D4", 1), ("D4", 4),
        ],
    },
    {
        "stem": "08_jingle_bells",
        "title": "Jingle Bells",
        "composer": "James Lord Pierpont",
        "meter": "4/4",
        "notes": [
            ("F#4", 2), ("F#4", 2), ("F#4", 4),
            ("F#4", 2), ("F#4", 2), ("F#4", 4),
            ("F#4", 2), ("A4", 2), ("D4", 3), ("E4", 1),
            ("F#4", 8),
            ("G4", 2), ("G4", 2), ("G4", 3), ("G4", 1),
            ("G4", 2), ("F#4", 2), ("F#4", 1), ("F#4", 1), ("F#4", 2),
            ("F#4", 2), ("E4", 2), ("E4", 2), ("F#4", 2),
            ("E4", 4), ("A4", 4),
        ],
    },
]
# fmt: on


def default_root() -> Path:
    """Same resolution the FolderProvider uses: env override, else the data dir."""
    env = os.environ.get(f"TENTACLE_LIB_{SOURCE.upper()}_ROOT")
    if env:
        return Path(env)
    return Path(__file__).resolve().parents[2] / "_library" / SOURCE


def _build_xml(tune: dict) -> str:
    """One tune as MusicXML text, via music21 (correct divisions/beams/attributes
    for free — the app's reader and grader both consume real MusicXML)."""
    from music21 import instrument as m21instrument
    from music21 import key as m21key
    from music21 import metadata as m21metadata
    from music21 import meter as m21meter
    from music21 import note as m21note
    from music21 import stream as m21stream

    from music21 import tempo as m21tempo

    part = m21stream.Part()
    part.insert(0, m21instrument.Violin())
    part.append(m21key.KeySignature(2))  # D major — the beginner violin's home key
    part.append(m21meter.TimeSignature(tune["meter"]))
    # A stated, honest tempo: these are meant slow. Without a mark the difficulty
    # rater assumes 100 and play-along falls back to its own default.
    part.append(m21tempo.MetronomeMark(number=80))
    for pitch, eighths in tune["notes"]:
        n = m21note.Rest() if pitch is None else m21note.Note(pitch)
        n.duration.quarterLength = eighths / 2
        part.append(n)

    score = m21stream.Score()
    score.metadata = m21metadata.Metadata()
    score.metadata.title = tune["title"]
    score.metadata.composer = tune["composer"]
    score.append(part)

    from .convert import to_musicxml
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        fp = Path(td) / "song.musicxml"
        score.write("musicxml", fp=fp)
        return to_musicxml(fp)


def ensure_first_songs(db_path: str | Path | None = None, root: str | Path | None = None) -> int:
    """Materialise + ingest + difficulty-rate the set. Returns rows ingested
    (0 when already current). Safe to call on every boot."""
    root = Path(root) if root else default_root()
    marker = root / ".version"

    conn = catalog.connect(db_path)
    try:
        have = conn.execute(
            "SELECT count(*) FROM scores WHERE source = ?", (SOURCE,)
        ).fetchone()[0]
        current = False
        try:
            current = marker.read_text().strip() == str(VERSION)
        except OSError:
            pass
        if current and have == len(TUNES):
            return 0

        root.mkdir(parents=True, exist_ok=True)
        for tune in TUNES:
            (root / f"{tune['stem']}.musicxml").write_text(_build_xml(tune), encoding="utf-8")

        # split=False: each file IS one tune; the movement splitter has nothing to say.
        n = ingest_folder.ingest(SOURCE, root, db_path=db_path, split=False)

        # These are songs, not exercises — and "folk" is a filter the client offers.
        conn.execute("UPDATE scores SET genre = 'folk' WHERE source = ?", (SOURCE,))
        conn.commit()

        # Difficulty on the spot: the whole point is that a beginner FINDS these
        # via the level filter, which hides unrated pieces.
        rated = 0
        for row in conn.execute("SELECT uid, rel_path FROM scores WHERE source = ?", (SOURCE,)):
            try:
                xml = (root / row["rel_path"]).read_text(encoding="utf-8")
                result = difficulty.analyze_musicxml(xml)
                if result is not None:
                    difficulty.store(conn, row["uid"], result)
                    rated += 1
            except Exception:  # noqa: BLE001 - one unratable tune must not sink the set
                log.exception("first songs: difficulty failed for %s", row["uid"])
        log.info("first songs: ingested %d, rated %d", n, rated)

        try:
            marker.write_text(str(VERSION))
        except OSError:
            pass  # no marker → rebuilt next boot; harmless, just wasted work
        return n
    finally:
        conn.close()
