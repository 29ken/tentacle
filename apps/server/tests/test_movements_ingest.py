"""Ingest-time movement splitting end-to-end.

A bundled multi-movement work dropped into a folder source must ingest as one
catalog row PER movement — grouped by ``work_uid``, ordered by ``movement_number``,
each materialised as its own file so the normal serve/notes path works unchanged.
Uses the public-domain Bach fixtures in testdata/movements.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from app.library import catalog, ingest_folder
from app.library.movements import detect_movements
from app.library.providers.folder import FolderProvider

FIX = Path(__file__).resolve().parent.parent / "testdata" / "movements"
# work stem -> expected movement count
BUNDLED = {"bwv1001": 4, "bwv1004": 5, "bwv1006": 7}


def _has_fixtures() -> bool:
    return FIX.exists() and all((FIX / f"{s}.mxl").exists() for s in BUNDLED)


pytestmark = pytest.mark.skipif(not _has_fixtures(), reason="movement fixtures not downloaded")


@pytest.fixture
def ingested(tmp_path, monkeypatch):
    root = tmp_path / "lib"
    root.mkdir()
    for stem in BUNDLED:
        shutil.copy(FIX / f"{stem}.mxl", root / f"{stem}.mxl")
    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    monkeypatch.setenv("TENTACLE_LIB_CUSTOM_ROOT", str(root))
    n = ingest_folder.ingest("custom", root, db_path=db, split=True)
    return {"root": root, "db": db, "n": n}


def test_bundled_works_split_into_grouped_ordered_movements(ingested):
    conn = catalog.connect(ingested["db"])
    rows = [dict(r) for r in conn.execute("SELECT * FROM scores").fetchall()]
    assert len(rows) == sum(BUNDLED.values())  # 4 + 5 + 7 = 16, no bundled rows

    # Every row is a movement: has a work_uid and a movement_number.
    assert all(r["work_uid"] and r["movement_number"] for r in rows)

    # Exactly three works, each with a contiguous 1..k movement numbering.
    works: dict[str, list[int]] = {}
    for r in rows:
        works.setdefault(r["work_uid"], []).append(r["movement_number"])
    assert len(works) == len(BUNDLED)
    assert sorted(len(v) for v in works.values()) == sorted(BUNDLED.values())
    for nums in works.values():
        assert sorted(nums) == list(range(1, len(nums) + 1))


def test_movement_titles_carry_dance_names(ingested):
    conn = catalog.connect(ingested["db"])
    titles = " | ".join(r[0] for r in conn.execute("SELECT title FROM scores")).lower()
    for dance in ("allemanda", "ciaccona", "preludio", "gavotte", "gigue", "adagio", "fuga"):
        assert dance in titles, dance


def test_each_movement_is_servable_single_movement(ingested):
    from music21 import converter

    conn = catalog.connect(ingested["db"])
    provider = FolderProvider("custom")
    rows = [dict(r) for r in conn.execute("SELECT uid, rel_path FROM scores").fetchall()]
    for r in rows:
        # File materialised under _movements/ and resolvable via the serve path.
        assert r["rel_path"].startswith("_movements/")
        assert provider.musicxml_path(r["uid"]) is not None
        xml = provider.musicxml(r["uid"])
        assert "<score-partwise" in xml
        # A served movement is itself a single movement (no further splitting).
        assert len(detect_movements(converter.parse(xml, format="musicxml"))) == 1


def test_reingest_is_idempotent(ingested):
    # The generated _movements/ files must not be re-indexed as standalone scores.
    n2 = ingest_folder.ingest("custom", ingested["root"], db_path=ingested["db"], split=True)
    assert n2 == sum(BUNDLED.values())


def test_split_disabled_indexes_whole_works(tmp_path, monkeypatch):
    root = tmp_path / "lib"
    root.mkdir()
    for stem in BUNDLED:
        shutil.copy(FIX / f"{stem}.mxl", root / f"{stem}.mxl")
    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    n = ingest_folder.ingest("custom", root, db_path=db, split=False)
    assert n == len(BUNDLED)  # one row per file
    conn = catalog.connect(db)
    assert all(r[0] is None for r in conn.execute("SELECT work_uid FROM scores"))
    # No _movements/ directory created when splitting is off.
    assert not (root / "_movements").exists()
