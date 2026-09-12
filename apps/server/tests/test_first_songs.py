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


def test_the_boot_seed_targets_the_catalog_the_server_booted_with(tmp_path, monkeypatch):
    """The lifespan seeds the first songs on a background thread. It used to call
    ensure_first_songs() with no arguments, so the thread resolved TENTACLE_LIBRARY_DB
    whenever it got scheduled — on a busy CI runner, after the next test had pointed
    that variable at its own scratch catalog, which then held eight songs it never
    asked for ("10 == 2" in test_search_spans_sources). The catalog is decided at
    boot now and handed to the worker explicitly."""
    import threading

    from fastapi.testclient import TestClient

    from app import main
    from app.library import first_songs

    booted_db = tmp_path / "booted.db"
    booted_root = tmp_path / "booted-root"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(booted_db))
    monkeypatch.setenv("TENTACLE_LIB_FIRSTSONGS_ROOT", str(booted_root))

    calls: list[tuple[object, object]] = []

    def record(db_path=None, root=None):
        calls.append((db_path, root))
        return 0

    monkeypatch.setattr(first_songs, "ensure_first_songs", record)

    with TestClient(main.app):
        # The next test's move, made while the seed thread may not have run yet.
        monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(tmp_path / "somebody-elses.db"))
        for t in threading.enumerate():
            if t.name == "first-songs-seed":
                t.join(timeout=10)

    assert calls, "the boot did not seed"
    db_path, root = calls[-1]
    assert db_path is not None and str(db_path) == str(booted_db), (
        f"seed targeted {db_path!r}, not the catalog the server booted with"
    )
    assert root is not None and str(root) == str(booted_root)
