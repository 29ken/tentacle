"""The First Songs seed: eight beginner tunes materialised, ingested, and rated.

What a beginner actually depends on: the set exists after one call, every tune is
difficulty-rated (the level filter HIDES unrated pieces), they surface under
tier=beginner and sort easiest-ish, the provider serves real MusicXML, and a
second boot does no work.
"""

from pathlib import Path

from app.library import catalog, first_songs
from app.library.providers.base import REGISTRY


def _seeded(tmp_path, monkeypatch):
    db = tmp_path / "library.db"
    root = tmp_path / "firstsongs"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    monkeypatch.setenv("TENTACLE_LIB_FIRSTSONGS_ROOT", str(root))
    n = first_songs.ensure_first_songs(db_path=db, root=root)
    return db, root, n


def test_seed_ingests_and_rates_every_tune(tmp_path, monkeypatch):
    db, root, n = _seeded(tmp_path, monkeypatch)
    assert n == len(first_songs.TUNES) == 8

    conn = catalog.connect(db)
    try:
        rows, total = catalog.search(conn, "", 1, 50, source="firstsongs")
        assert total == 8
        titles = {r["title"] for r in rows}
        assert "Hot Cross Buns" in titles and "Twinkle, Twinkle, Little Star" in titles
        # All violin, all tagged as songs (the client's "folk" genre filter).
        assert all(r["genre"] == "folk" for r in rows)

        # Every tune is rated — the beginner level filter hides unrated pieces, so
        # an unrated First Song would defeat its own purpose. And every one of them
        # bands Beginner: these are first-position quarter-note nursery tunes, and a
        # First Song that comes out Intermediate means the tune data or the scorer
        # regressed. (Four of them DID, under the v1 scorer, because endurance was
        # counted in measures — see test_difficulty's endurance invariant.)
        for r in rows:
            d = conn.execute(
                "SELECT difficulty, grade, tier FROM score_difficulty WHERE uid = ?",
                (r["uid"],),
            ).fetchone()
            assert d is not None, f"{r['title']} is unrated"
            assert d["tier"] == "Beginner", f"{r['title']} banded {d['tier']}"
            assert d["grade"] <= 3, f"{r['title']} rated grade {d['grade']}"

        # The reason this set exists: browsing Beginner finds a real first shelf.
        rows, total = catalog.search(conn, "", 1, 50, tier="beginner")
        beginner_uids = {r["uid"] for r in rows}
        assert sum(1 for r in beginner_uids if r.startswith("firstsongs:")) == 8
    finally:
        conn.close()


def test_provider_serves_the_tunes(tmp_path, monkeypatch):
    db, root, _ = _seeded(tmp_path, monkeypatch)
    conn = catalog.connect(db)
    try:
        row = next(
            r
            for r in conn.execute("SELECT uid, title FROM scores WHERE source='firstsongs'")
            if r["title"] == "Hot Cross Buns"
        )
    finally:
        conn.close()
    xml = REGISTRY["firstsongs"].musicxml(row["uid"])
    assert "<score-partwise" in xml and "Hot Cross Buns" in xml


def test_seed_is_idempotent_and_versioned(tmp_path, monkeypatch):
    db, root, n = _seeded(tmp_path, monkeypatch)
    assert n == 8
    # Same version, same rows: the second boot must do nothing.
    assert first_songs.ensure_first_songs(db_path=db, root=root) == 0
    # A version bump (edited TUNES) rebuilds.
    (Path(root) / ".version").write_text("0")
    assert first_songs.ensure_first_songs(db_path=db, root=root) == 8
