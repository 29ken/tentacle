"""Tests for the musicxml.com source registry + the download/ingest wiring.

No network: the clone step is monkeypatched to drop a sample MusicXML file in place,
then the real FolderProvider + ingest_folder index and serve it — proving a new git
source (josquin/asap/symbtr/seils) goes end-to-end exactly like the built-in presets.
"""

from pathlib import Path

import pytest

from app.library import download_source
from app.library.providers import get_provider
from app.library.sources import BY_NAME, FOLDER_PRESETS, GIT_SOURCES, SOURCES

_VALID_STATUS = {
    "integrated", "git", "musescore", "api", "discovery", "scrape", "paid", "non_xml",
}

_SAMPLE_XML = (
    '<?xml version="1.0"?><score-partwise>'
    "<work><work-title>Test Madrigal</work-title></work>"
    '<identification><creator type="composer">Anon</creator></identification>'
    "<part-list></part-list></score-partwise>"
)


def test_registry_is_well_formed():
    # All 28 musicxml.com sources, each with a sane, unique, valid record.
    assert len(SOURCES) == 28
    names = [s.name for s in SOURCES]
    assert len(names) == len(set(names)), "source names must be unique"
    for s in SOURCES:
        assert s.status in _VALID_STATUS, f"{s.name}: bad status {s.status}"
        assert s.url.startswith("http")
        assert s.formats, f"{s.name}: declare at least one format"
        # Only auto-ingestable (git) sources are exposed as working presets.
        assert s.ingestable == (s.status == "git" and s.repo is not None)


def test_git_sources_are_the_registered_folder_presets():
    # The git sources (josquin, asap, symbtr, seils) become FolderProvider presets.
    assert set(FOLDER_PRESETS) == set(GIT_SOURCES)
    assert {"josquin", "asap", "symbtr", "seils"} <= set(FOLDER_PRESETS)
    for name in FOLDER_PRESETS:
        prov = get_provider(name)
        assert prov is not None, f"{name} should be a registered provider"
        assert GIT_SOURCES[name].repo  # has a clone URL


def test_sources_endpoint_reports_status():
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client:
        data = client.get("/library/sources").json()["sources"]
    assert len(data) == 28
    by_name = {s["name"]: s for s in data}
    # A working git add, a registered live provider, and a paid/no-go are all honest.
    assert by_name["seils"]["ingestable"] and by_name["seils"]["registered"]
    assert by_name["imslp"]["status"] == "integrated"
    assert by_name["musicalion"]["status"] == "paid"
    assert by_name["musicalion"]["ingestable"] is False
    # Every ingestable source is actually registered as a provider.
    for s in data:
        if s["ingestable"]:
            assert s["registered"], f"{s['name']} ingestable but not registered"


def test_download_source_rejects_non_git_sources():
    # Paid / API / Finale sources can't be auto-cloned — fail with a clear message.
    with pytest.raises(ValueError, match="unknown source"):
        download_source.fetch("does-not-exist")
    with pytest.raises(ValueError, match="not an auto-cloneable"):
        download_source.fetch("musicalion")   # paid
    with pytest.raises(ValueError, match="not an auto-cloneable"):
        download_source.fetch("mozart_sonatas")  # musescore (needs CLI export)


def test_download_then_ingest_end_to_end(tmp_path, monkeypatch):
    # Stand in for `git clone` (no network): create the dest + a sample score, then run
    # the real ingest_folder + FolderProvider against it.
    from app.library import ingest_folder
    from app.library.providers.folder import FolderProvider

    def fake_clone(url, dest, *, recursive=False):
        dest = Path(dest)
        (dest / "madrigals").mkdir(parents=True, exist_ok=True)
        (dest / "madrigals" / "m1.musicxml").write_text(_SAMPLE_XML, encoding="utf-8")
        return dest

    monkeypatch.setattr(download_source, "clone", fake_clone)

    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    root = tmp_path / "seils"
    monkeypatch.setenv("TENTACLE_LIB_SEILS_ROOT", str(root))

    dest = download_source.fetch("seils", root=root)
    assert (dest / "madrigals" / "m1.musicxml").exists()

    n = ingest_folder.ingest("seils", root, db_path=db)
    assert n == 1
    rows, _ = FolderProvider("seils").search("madrigal", 1, 10)
    assert rows and rows[0]["title"] == "Test Madrigal"


def test_by_name_lookup():
    assert BY_NAME["asap"].title.startswith("ASAP")
    assert download_source.by_name("asap").repo.endswith("asap-dataset")
    assert download_source.by_name("nope") is None
