"""Tests for the searchable MusicXML library (PDMX provider).

No network and no real PDMX download: we build a tiny synthetic PDMX directory
(a master CSV + a couple of .mxl files), ingest it, and exercise the catalog,
provider, and HTTP endpoints end-to-end — including the no-license-conflict filter.
"""

import zipfile

import pytest

from app.library import catalog, ingest, ingest_thesession
from app.library.mxl import read_musicxml
from app.library.providers.base import REGISTRY, register
from app.library.providers.pdmx import PdmxProvider
from app.library.providers.thesession import TheSessionProvider
from music21 import converter

_CONTAINER = (
    '<?xml version="1.0"?><container><rootfiles>'
    '<rootfile full-path="score.xml"/></rootfiles></container>'
)


def _make_mxl(path, xml: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("META-INF/container.xml", _CONTAINER)
        z.writestr("score.xml", xml)


@pytest.fixture
def pdmx_dataset(tmp_path, truth_xml, errors_xml, monkeypatch):
    """A miniature PDMX dataset: scale.mxl (clean) + twinkle.mxl (license conflict).

    Points the shared catalog at a temp DB via env so the providers/API (which use
    the global ``catalog.connect()``) read this dataset.
    """
    root = tmp_path / "pdmx"
    _make_mxl(root / "scores" / "scale.mxl", truth_xml)
    _make_mxl(root / "scores" / "twinkle.mxl", errors_xml)
    (root / "PDMX.csv").write_text(
        "title,composer,genres,n_notes,mxl,is_license_conflict\n"
        "C Major Scale,Trad,exercise,8,scores/scale.mxl,0\n"
        "Twinkle,Mozart,classical,7,scores/twinkle.mxl,1\n",  # conflict -> skipped
        encoding="utf-8",
    )
    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    n = ingest.ingest(root=root, db_path=db, limit=None)
    return {"root": root, "db": db, "ingested": n}


def test_search_on_uningested_catalog_is_empty_not_error(tmp_path):
    # Regression: querying before any ingestion must return ([], 0), not crash
    # with "no such table: scores".
    conn = catalog.connect(tmp_path / "fresh.db")
    try:
        rows, total = catalog.search(conn, "anything", 1, 20)
        assert rows == [] and total == 0
        assert catalog.get(conn, "pdmx:nope") is None
    finally:
        conn.close()


def test_search_matching_is_forgiving(tmp_path):
    conn = catalog.connect(tmp_path / "m.db")
    catalog.insert_many(
        conn,
        [
            {"uid": "pdmx:1", "source": "pdmx", "ext_id": "1", "title": "Moonlight Sonata",
             "composer": "Beethoven", "genre": "classical", "n_notes": 100, "tempo_bpm": 60,
             "rel_path": "1.mxl", "license": None},
            {"uid": "pdmx:2", "source": "pdmx", "ext_id": "2", "title": "The Maid Reel",
             "composer": "Traditional", "genre": "reel", "n_notes": 50, "tempo_bpm": None,
             "rel_path": "2.mxl", "license": None},
            {"uid": "pdmx:3", "source": "pdmx", "ext_id": "3", "title": "Slavonic Dance",
             "composer": "Dvořák", "genre": "classical", "n_notes": 80, "tempo_bpm": None,
             "rel_path": "3.mxl", "license": None},
        ],
    )
    try:
        # prefix: a partial word finds it
        rows, _ = catalog.search(conn, "moon", 1, 20)
        assert any(r["uid"] == "pdmx:1" for r in rows)
        # precise AND: both words must match -> just the sonata
        rows, total = catalog.search(conn, "moonlight sonata", 1, 20)
        assert total == 1 and rows[0]["uid"] == "pdmx:1"
        # Loosening: no row has BOTH words, so it falls back to the rarer one —
        # never to "either", which would drag in everything the common word hits.
        rows, _ = catalog.search(conn, "moonlight reel", 1, 20)
        assert {r["uid"] for r in rows} <= {"pdmx:1", "pdmx:2"} and rows
        # accent folding: ascii query matches the accented composer
        rows, _ = catalog.search(conn, "dvorak", 1, 20)
        assert any(r["uid"] == "pdmx:3" for r in rows)
    finally:
        conn.close()


def test_search_keeps_the_distinctive_word_required(tmp_path):
    """A composer we don't have must return nothing, not every "violin concerto".

    Searching "sibelius violin concerto" used to loosen an unmatched AND into an OR
    over every word, so it answered with ~1200 concertos by everyone except Sibelius.
    """
    conn = catalog.connect(tmp_path / "d.db")
    catalog.insert_many(
        conn,
        [
            {"uid": f"pdmx:{i}", "source": "pdmx", "ext_id": str(i), "title": title,
             "composer": composer, "genre": "classical", "n_notes": 100,
             "tempo_bpm": None, "rel_path": f"{i}.mxl", "license": None}
            for i, (title, composer) in enumerate([
                ("Violin Concerto Op. 35", "Tchaikovsky"),
                ("Violin Concerto Op. 64", "Mendelssohn"),
                ("Violin Concerto in A minor BWV 1041", "J.S. Bach"),
                ("Moonlight Sonata", "Beethoven"),
            ])
        ],
    )
    try:
        # The one word that carries the query matches nothing -> nothing matches.
        assert catalog.search(conn, "sibelius violin concerto", 1, 20) == ([], 0)
        # A composer we DO have still narrows to their concerto, not all of them.
        rows, total = catalog.search(conn, "tchaikovsky violin concerto", 1, 20)
        assert total == 1 and rows[0]["uid"] == "pdmx:0"
        # And a plain two-word AND is untouched.
        assert catalog.search(conn, "violin concerto", 1, 20)[1] == 3
        # A bare opus number the catalog never indexed is a detail, not the subject:
        # it gets dropped so the rest of the query can still land.
        rows, total = catalog.search(conn, "moonlight sonata op 27", 1, 20)
        assert total == 1 and rows[0]["uid"] == "pdmx:3"
    finally:
        conn.close()


def test_search_caps_the_word_count(tmp_path):
    """A junk query must cost bounded work — the route has no auth or rate limit.

    The loosening retry runs a doc-frequency probe per word and then a COUNT + a
    SELECT per dropped word, so the SQL a query buys grows as the square of the
    word count: 800 words in one GET measured 18 s of CPU. Only the first
    _MAX_TERMS words are searched now.
    """
    conn = catalog.connect(tmp_path / "cap.db")
    catalog.insert_many(
        conn,
        [{"uid": "pdmx:1", "source": "pdmx", "ext_id": "1", "title": "Moonlight Sonata",
          "composer": "Beethoven", "genre": "classical", "n_notes": 100, "tempo_bpm": None,
          "rel_path": "1.mxl", "license": None}],
    )
    junk = " ".join(f"zzq{i}" for i in range(800))
    try:
        assert len(catalog._terms(junk)) == catalog._MAX_TERMS
        statements = []
        conn.set_trace_callback(statements.append)
        assert catalog.search(conn, junk, 1, 20) == ([], 0)
        conn.set_trace_callback(None)
        matches = [s for s in statements if "scores MATCH" in s]
        # Uncapped this ran ~1600 MATCHes; the cap keeps it in the dozens.
        assert len(matches) < 50
    finally:
        conn.close()


def test_search_sort_by_composer(tmp_path):
    conn = catalog.connect(tmp_path / "s.db")
    catalog.insert_many(
        conn,
        [
            {"uid": "pdmx:1", "source": "pdmx", "ext_id": "1", "title": "Zeta",
             "composer": "Mozart", "genre": "classical", "n_notes": 10, "tempo_bpm": None,
             "rel_path": "1.mxl", "license": None},
            {"uid": "pdmx:2", "source": "pdmx", "ext_id": "2", "title": "Alpha",
             "composer": "Bach", "genre": "classical", "n_notes": 20, "tempo_bpm": None,
             "rel_path": "2.mxl", "license": None},
            {"uid": "pdmx:3", "source": "pdmx", "ext_id": "3", "title": "Beta",
             "composer": None, "genre": "folk", "n_notes": 30, "tempo_bpm": None,
             "rel_path": "3.mxl", "license": None},
        ],
    )
    try:
        rows, _ = catalog.search(conn, "", 1, 20, sort="composer")
        composers = [r["composer"] for r in rows]
        assert composers == ["Bach", "Mozart", None]  # alpha by composer, NULLs last
        rows, _ = catalog.search(conn, "", 1, 20, sort="title")
        assert [r["title"] for r in rows] == ["Alpha", "Beta", "Zeta"]
    finally:
        conn.close()


def test_search_difficulty_filter_and_sort(tmp_path):
    """The beginner's browse: `tier` keeps only matching-banded pieces (unrated rows
    are hidden, not passed off as easy), and sort="difficulty" runs easiest-first
    with unrated rows last."""
    from app.library import difficulty

    conn = catalog.connect(tmp_path / "diff.db")
    catalog.insert_many(
        conn,
        [
            {"uid": "pdmx:easy", "source": "pdmx", "ext_id": "easy", "title": "Open Strings",
             "composer": "Trad", "genre": "exercise", "n_notes": 8, "tempo_bpm": None,
             "rel_path": "e.mxl", "license": None},
            {"uid": "pdmx:mid", "source": "pdmx", "ext_id": "mid", "title": "A Reel",
             "composer": "Trad", "genre": "folk", "n_notes": 80, "tempo_bpm": None,
             "rel_path": "m.mxl", "license": None},
            {"uid": "pdmx:hard", "source": "pdmx", "ext_id": "hard", "title": "Caprice",
             "composer": "Paganini", "genre": "classical", "n_notes": 900, "tempo_bpm": None,
             "rel_path": "h.mxl", "license": None},
            {"uid": "pdmx:unrated", "source": "pdmx", "ext_id": "unrated", "title": "Aria",
             "composer": "Anon", "genre": "classical", "n_notes": 50, "tempo_bpm": None,
             "rel_path": "u.mxl", "license": None},
        ],
    )
    difficulty.ensure_table(conn)
    conn.executemany(
        "INSERT INTO score_difficulty "
        "(uid, difficulty, grade, tier, sub_level, label, subscores, version, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?)",
        [
            ("pdmx:easy", 5, 1, "Beginner", "Early", "Early Beginner", "{}", 1, "t"),
            ("pdmx:mid", 40, 6, "Intermediate", "Mid", "Mid Intermediate", "{}", 1, "t"),
            ("pdmx:hard", 92, 10, "Professional", "", "Professional", "{}", 1, "t"),
        ],
    )
    conn.commit()
    try:
        # Tier filter: only the matching band, case-insensitively; the unrated row
        # never sneaks in.
        rows, total = catalog.search(conn, "", 1, 20, tier="beginner")
        assert total == 1 and rows[0]["uid"] == "pdmx:easy"
        # Easiest-first sort: rated ascending, unrated last (not posing as easy).
        rows, _ = catalog.search(conn, "", 1, 20, sort="difficulty")
        assert [r["uid"] for r in rows] == ["pdmx:easy", "pdmx:mid", "pdmx:hard", "pdmx:unrated"]
        # The sort holds on the full-text MATCH path too, not just browse.
        rows, _ = catalog.search(conn, "trad", 1, 20, sort="difficulty")
        assert [r["uid"] for r in rows] == ["pdmx:easy", "pdmx:mid"]
    finally:
        conn.close()


def test_search_difficulty_without_sidecar_degrades(tmp_path):
    # A never-backfilled catalog has no score_difficulty table: the filter finds
    # nothing (honest — nothing IS rated) and the sort falls back instead of crashing.
    conn = catalog.connect(tmp_path / "nodiff.db")
    catalog.insert_many(
        conn,
        [{"uid": "pdmx:1", "source": "pdmx", "ext_id": "1", "title": "Aria", "composer": "Anon",
          "genre": "classical", "n_notes": 10, "tempo_bpm": None, "rel_path": "a.mxl",
          "license": None}],
    )
    try:
        assert catalog.search(conn, "", 1, 20, tier="beginner") == ([], 0)
        rows, total = catalog.search(conn, "", 1, 20, sort="difficulty")
        assert total == 1 and rows[0]["uid"] == "pdmx:1"
    finally:
        conn.close()


def test_ingest_folder_extracts_metadata_and_serves(tmp_path, monkeypatch):
    # Generic folder ingester: index a repo of .musicxml, pulling title + composer
    # from the header so search-by-composer works, then serve the file.
    from app.library import ingest_folder
    from app.library.providers.folder import FolderProvider

    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    root = tmp_path / "openscore"
    (root / "sub").mkdir(parents=True)
    xml = (
        '<?xml version="1.0"?><score-partwise>'
        "<work><work-title>Clair de Lune</work-title></work>"
        '<identification><creator type="composer">Claude Debussy</creator></identification>'
        "<part-list></part-list></score-partwise>"
    )
    (root / "sub" / "clair.musicxml").write_text(xml, encoding="utf-8")
    monkeypatch.setenv("TENTACLE_LIB_OPENSCORE_ROOT", str(root))

    n = ingest_folder.ingest("openscore", root, db_path=db)
    assert n == 1

    prov = FolderProvider("openscore")
    rows, _ = prov.search("debussy", 1, 10)  # matched via extracted composer
    assert rows and rows[0]["title"] == "Clair de Lune"
    assert rows[0]["composer"] == "Claude Debussy"
    assert "score-partwise" in prov.musicxml(rows[0]["uid"])


def test_music21_corpus_ingest_and_serve(tmp_path, monkeypatch):
    # The bundled, offline, public-domain classical corpus — free, no download.
    from app.library import ingest_music21
    from app.library.providers import get_provider

    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    n = ingest_music21.ingest(db_path=db, limit=25)
    assert n == 25

    conn = catalog.connect(db)
    rows, total = catalog.search(conn, "", 1, 25, source="music21")
    conn.close()
    assert total == 25
    assert any(r["composer"] for r in rows)  # composer metadata populated
    xml = get_provider("music21").musicxml(rows[0]["uid"])  # served via corpus root
    assert "score-partwise" in xml


def test_read_mxl_round_trips(tmp_path, truth_xml):
    p = tmp_path / "x.mxl"
    _make_mxl(p, truth_xml)
    xml = read_musicxml(p)
    assert "score-partwise" in xml
    assert len(converter.parse(xml, format="musicxml").parts) >= 1  # parseable MusicXML


def test_ingest_skips_license_conflicts(pdmx_dataset):
    # Two rows in the CSV, but the conflicted one (Twinkle) is dropped.
    assert pdmx_dataset["ingested"] == 1
    conn = catalog.connect(pdmx_dataset["db"])
    rows, total = catalog.search(conn, "", 1, 50)
    conn.close()
    assert total == 1
    assert rows[0]["title"] == "C Major Scale"


def test_catalog_full_text_search(pdmx_dataset):
    conn = catalog.connect(pdmx_dataset["db"])
    try:
        hits, _ = catalog.search(conn, "scale", 1, 20)
        assert len(hits) == 1 and hits[0]["uid"] == "pdmx:scale"
        # The conflicted piece was never indexed.
        none, total = catalog.search(conn, "twinkle", 1, 20)
        assert total == 0 and none == []
    finally:
        conn.close()


def test_provider_serves_musicxml(pdmx_dataset):
    prov = PdmxProvider(root=pdmx_dataset["root"])  # catalog DB from env (fixture)
    assert prov.get("pdmx:scale")["title"] == "C Major Scale"
    xml = prov.musicxml("pdmx:scale")
    assert "score-partwise" in xml
    assert prov.musicxml_path("pdmx:scale").exists()
    with pytest.raises(FileNotFoundError):
        prov.musicxml("pdmx:missing")


@pytest.fixture
def library_client(pdmx_dataset):
    """A TestClient with the 'pdmx' provider pointed at the synthetic dataset."""
    from fastapi.testclient import TestClient

    from app import main

    original = REGISTRY.get("pdmx")
    register(PdmxProvider(root=pdmx_dataset["root"]))  # catalog DB from env (fixture)
    try:
        with TestClient(main.app) as client:
            yield client
    finally:
        if original is not None:
            register(original)


def test_search_endpoint(library_client):
    body = library_client.get("/library/search", params={"q": "scale"}).json()
    assert body["total"] == 1
    score = body["results"][0]
    assert score["uid"] == "pdmx:scale"
    assert score["source"] == "pdmx"
    assert score["musicxml_url"] == "/library/pdmx/scale/musicxml"
    assert "pdmx" in body["sources"]


def test_musicxml_and_notes_endpoints(library_client):
    xml = library_client.get("/library/pdmx/scale/musicxml")
    assert xml.status_code == 200 and "score-partwise" in xml.text

    notes = library_client.get("/library/pdmx/scale/notes").json()
    assert notes["tempo_bpm"] > 0
    assert len(notes["notes"]) >= 1  # parse_score worked on the library .mxl


def test_unknown_score_and_source_404(library_client):
    assert library_client.get("/library/pdmx/nope/musicxml").status_code == 404
    assert library_client.get("/library/bogus/x").status_code == 404


# --- The Session provider (ABC -> MusicXML) ---

_TUNES_CSV = (
    "tune_id,setting_id,name,type,meter,mode,abc\n"
    '1,1,Test Reel,reel,4/4,Dmajor,"|:DEFG ABcd|efge dBAF:|"\n'
)


def test_thesession_ingest_and_abc_to_musicxml(tmp_path, monkeypatch):
    db = tmp_path / "library.db"
    root = tmp_path / "thesession"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    csv_path = tmp_path / "tunes.csv"
    csv_path.write_text(_TUNES_CSV, encoding="utf-8")

    n = ingest_thesession.ingest(source_file=csv_path, root=root, db_path=db)
    assert n == 1

    prov = TheSessionProvider(root=root)
    row = prov.get("thesession:1")
    assert row["title"] == "Test Reel" and row["genre"] == "reel"
    xml = prov.musicxml("thesession:1")  # ABC -> MusicXML via music21
    assert "score-partwise" in xml
    assert len(converter.parse(xml, format="musicxml").parts) >= 1


def test_musicxml_endpoint_converts_a_non_musicxml_source(tmp_path, monkeypatch):
    """GET /{source}/{id}/musicxml must serve MusicXML even when the file on disk
    isn't. The endpoint reuses the path it resolved for the ETag, and reading that
    path verbatim handed The Session's ABC back under the MusicXML content type —
    OSMD threw on every tune while /notes still worked, so it looked like a
    rendering bug rather than a serving one."""
    from fastapi.testclient import TestClient

    from app import main

    db = tmp_path / "library.db"
    root = tmp_path / "thesession"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    csv_path = tmp_path / "tunes.csv"
    csv_path.write_text(_TUNES_CSV, encoding="utf-8")
    assert ingest_thesession.ingest(source_file=csv_path, root=root, db_path=db) == 1

    original = REGISTRY.get("thesession")
    register(TheSessionProvider(root=root))
    try:
        with TestClient(main.app) as client:
            res = client.get("/library/thesession/1/musicxml")
    finally:
        if original is not None:
            register(original)

    assert res.status_code == 200, res.text
    assert "score-partwise" in res.text
    assert not res.text.lstrip().startswith("X:")  # the raw ABC, served as MusicXML


def test_search_spans_sources(tmp_path, monkeypatch, truth_xml):
    # Both providers write to one catalog; an unfiltered search returns both,
    # and a source filter narrows it.
    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))

    pdmx_root = tmp_path / "pdmx"
    _make_mxl(pdmx_root / "scale.mxl", truth_xml)
    (pdmx_root / "PDMX.csv").write_text(
        "title,genres,mxl,is_license_conflict\nScale,exercise,scale.mxl,0\n", encoding="utf-8"
    )
    ingest.ingest(root=pdmx_root, db_path=db)

    ts_root = tmp_path / "thesession"
    (tmp_path / "tunes.csv").write_text(_TUNES_CSV, encoding="utf-8")
    ingest_thesession.ingest(source_file=tmp_path / "tunes.csv", root=ts_root, db_path=db)

    conn = catalog.connect(db)
    try:
        _, total_all = catalog.search(conn, "", 1, 50)
        _, total_pdmx = catalog.search(conn, "", 1, 50, source="pdmx")
        _, total_ts = catalog.search(conn, "", 1, 50, source="thesession")
    finally:
        conn.close()
    assert total_all == 2
    assert total_pdmx == 1 and total_ts == 1


# --- IMSLP live provider (PDF discovery, external links) ---

_IMSLP_RESPONSE = {
    "query": {
        "searchinfo": {"totalhits": 2},
        "search": [
            {"pageid": 1, "title": "Symphony No.5 (Beethoven, Ludwig van)"},
            {"pageid": 2, "title": "Clair de lune (Debussy, Claude)"},
        ],
    }
}


def test_imslp_search_maps_to_external_links(monkeypatch):
    from app.library.providers import imslp as imslp_mod

    monkeypatch.setattr(imslp_mod, "fetch_json", lambda *a, **k: _IMSLP_RESPONSE)
    prov = imslp_mod.ImslpProvider()
    assert prov.live is True
    rows, total = prov.search("symphony", 1, 20)
    assert total == 2
    assert rows[0]["kind"] == "external"
    assert rows[0]["title"] == "Symphony No.5"
    assert rows[0]["composer"] == "Beethoven, Ludwig van"
    assert rows[0]["external_url"].startswith("https://imslp.org/wiki/")
    # No MusicXML for IMSLP — it's PDF scans.
    with pytest.raises(FileNotFoundError):
        prov.musicxml("imslp:1")
    # Empty query doesn't browse all of IMSLP.
    assert prov.search("", 1, 20) == ([], 0)
    # Every row needs its own id — this API sends no pageid, which once made them
    # all "imslp:None" (one React key, one destination, for the whole page).
    assert len({r["uid"] for r in rows}) == len(rows)
    assert "None" not in rows[0]["uid"]


def test_imslp_folds_redirects_onto_the_page_they_land_on(monkeypatch):
    """IMSLP indexes its redirect stubs, so one work arrives under several names.

    All three of these open the same page; the results list should say so once.
    """
    from app.library.providers import imslp as imslp_mod

    canonical = "Violin Concerto, Op.47 (Sibelius, Jean)"
    monkeypatch.setattr(
        imslp_mod, "fetch_json",
        lambda *a, **k: {"query": {"searchinfo": {"totalhits": 3}, "search": [
            {"title": canonical, "snippet": "|Performer Categories=Oistrakh, David"},
            {"title": "Violin Concerto in d, Op 47 (Sibelius, Jean)",
             # the matched words come back wrapped in <span>s — strip before parsing
             "snippet": f"#REDIRECT [[<span class='searchmatch'>Violin</span> {canonical[7:]}]]"},
            {"title": "Violin Concerto in d, Op.47 (Sibelius, Jean)",
             "snippet": f"#REDIRECT [[{canonical}]]"},
        ]}},
    )
    rows, total = imslp_mod.ImslpProvider().search("sibelius violin concerto", 1, 20)
    assert len(rows) == 1 and total == 1
    assert rows[0]["title"] == "Violin Concerto, Op.47"
    assert rows[0]["composer"] == "Sibelius, Jean"


def test_imslp_failure_is_a_502_without_server_paths(monkeypatch):
    """A live provider's failure surfaces its reason, not whatever local path a client
    library folded into the message."""
    from fastapi.testclient import TestClient

    from app import main
    from app.library.providers import imslp as imslp_mod

    def boom(*a, **k):
        raise RuntimeError("timed out reading /var/tmp/imslp-cache/page.json")

    monkeypatch.setattr(imslp_mod, "fetch_json", boom)
    with TestClient(main.app) as client:
        resp = client.get("/library/search", params={"q": "clair", "source": "imslp"})
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert "timed out" in detail and "/var/tmp" not in detail


def test_imslp_search_endpoint_is_external(monkeypatch):
    from fastapi.testclient import TestClient

    from app import main
    from app.library.providers import imslp as imslp_mod

    monkeypatch.setattr(imslp_mod, "fetch_json", lambda *a, **k: _IMSLP_RESPONSE)
    with TestClient(main.app) as client:
        body = client.get("/library/search", params={"q": "clair", "source": "imslp"}).json()
    assert body["total"] == 2 and "imslp" in body["sources"]
    score = body["results"][1]
    assert score["kind"] == "external"
    assert score["external_url"].startswith("https://imslp.org/wiki/")
    assert score["musicxml_url"] == ""  # external -> nothing to render in-app


def _scale_catalog_and_imslp(monkeypatch, tmp_path, truth_xml):
    """One local pdmx row ("Scale") + a mocked live IMSLP; returns nothing."""
    from app.library.providers import imslp as imslp_mod

    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    root = tmp_path / "pdmx"
    _make_mxl(root / "scale.mxl", truth_xml)
    (root / "PDMX.csv").write_text(
        "title,genres,mxl,is_license_conflict\nScale,exercise,scale.mxl,0\n", encoding="utf-8"
    )
    ingest.ingest(root=root, db_path=db)
    monkeypatch.setattr(imslp_mod, "fetch_json", lambda *a, **k: _IMSLP_RESPONSE)


def test_all_formats_search_merges_catalog_and_imslp(monkeypatch, tmp_path, truth_xml):
    # With format=all, a no-source search includes live IMSLP results alongside
    # the local catalog — so "famous composer" searches surface IMSLP's PDFs too.
    from fastapi.testclient import TestClient

    from app import main

    _scale_catalog_and_imslp(monkeypatch, tmp_path, truth_xml)
    with TestClient(main.app) as client:
        body = client.get("/library/search", params={"q": "scale", "format": "all"}).json()

    got = {r["source"] for r in body["results"]}
    assert "pdmx" in got and "imslp" in got
    assert body["total"] >= 3  # 1 local + 2 IMSLP


def test_default_format_is_playable_musicxml_only(monkeypatch, tmp_path, truth_xml):
    # The DEFAULT search shows only playable MusicXML: external (PDF) results from
    # live providers are excluded unless format=pdf/all is asked for.
    from fastapi.testclient import TestClient

    from app import main

    _scale_catalog_and_imslp(monkeypatch, tmp_path, truth_xml)
    with TestClient(main.app) as client:
        body = client.get("/library/search", params={"q": "scale"}).json()  # no format

    assert {r["source"] for r in body["results"]} == {"pdmx"}
    assert all(r["kind"] == "musicxml" for r in body["results"])


def test_format_pdf_returns_only_external_links(monkeypatch, tmp_path, truth_xml):
    from fastapi.testclient import TestClient

    from app import main

    _scale_catalog_and_imslp(monkeypatch, tmp_path, truth_xml)
    with TestClient(main.app) as client:
        body = client.get("/library/search", params={"q": "scale", "format": "pdf"}).json()
        bad = client.get("/library/search", params={"q": "x", "format": "vinyl"})

    assert body["results"] and {r["source"] for r in body["results"]} == {"imslp"}
    assert all(r["kind"] == "external" for r in body["results"])
    assert bad.status_code == 422  # whitelisted values only


def test_huge_scores_are_hidden_from_search(monkeypatch, tmp_path):
    # Scores with more than MAX_NOTES (10k) notes are hidden from search/browse —
    # both across all sources and within a single source; unknown counts are kept.
    from fastapi.testclient import TestClient

    from app import main

    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    conn = catalog.connect(db)
    rows = [
        {"uid": f"pdmx:{i}", "source": "pdmx", "ext_id": str(i), "title": t,
         "composer": None, "genre": "opera", "instrument": None, "is_solo": 1,
         "n_notes": n, "tempo_bpm": None, "rel_path": f"{i}.mxl", "license": None}
        for i, (t, n) in enumerate(
            [("Tiny Aria", 120), ("Unknown Size Aria", None), ("Monster Opera", 20_000)]
        )
    ]
    catalog.insert_many(conn, rows)
    conn.close()

    with TestClient(main.app) as client:
        browse = client.get("/library/search").json()  # empty q = browse
        search = client.get("/library/search", params={"q": "aria opera"}).json()
        one_src = client.get("/library/search", params={"source": "pdmx"}).json()

    for body in (browse, search, one_src):
        titles = {r["title"] for r in body["results"]}
        assert "Monster Opera" not in titles
        assert "Tiny Aria" in titles
        assert "Unknown Size Aria" in titles  # NULL note count is kept


def test_analyze_with_library_ref_resolves(library_client):
    # A missing library score is rejected before any audio work.
    import io

    resp = library_client.post(
        "/analyze",
        files={"audio": ("take.wav", io.BytesIO(b"RIFF....WAVE"), "audio/wav")},
        data={"library_source": "pdmx", "library_id": "nope"},
    )
    assert resp.status_code == 404


# --- PDMX download helper (no network: urlopen is monkeypatched) ----------------

import io  # noqa: E402
import tarfile  # noqa: E402

from app.library import _net, download_pdmx  # noqa: E402


def _fake_urlopen(payloads: dict):
    """Return a urlopen stand-in serving bytes by the file name in the URL."""
    import contextlib

    @contextlib.contextmanager
    def _open(url, *a, **k):
        name = url.split("/files/")[1].split("?")[0]
        yield io.BytesIO(payloads[name])

    return _open


def test_net_download_writes_atomically_and_skips_existing(tmp_path, monkeypatch):
    calls = {"n": 0}

    def _open(url, *a, **k):
        calls["n"] += 1
        return _fake_urlopen({"x": b"hello"})(url)

    monkeypatch.setattr(_net.urllib.request, "urlopen", _open)
    dest = tmp_path / "sub" / "x"
    url = "https://zenodo.org/records/1/files/x?download=1"

    assert _net.download(url, dest).read_bytes() == b"hello"
    assert not (tmp_path / "sub" / "x.part").exists()  # tmp cleaned up
    assert calls["n"] == 1

    _net.download(url, dest, skip_existing=True)  # already present -> no second fetch
    assert calls["n"] == 1


def test_download_pdmx_fetches_csv_and_extracts_tarball(tmp_path, monkeypatch):
    # Build a tiny mxl.tar.gz in memory.
    tar_buf = io.BytesIO()
    with tarfile.open(fileobj=tar_buf, mode="w:gz") as tar:
        data = b"<score/>"
        info = tarfile.TarInfo("mxl/a/song.mxl")
        info.size = len(data)
        tar.addfile(info, io.BytesIO(data))
    payloads = {"PDMX.csv": b"title,mxl,is_license_conflict\nSong,mxl/a/song.mxl,0\n",
                "mxl.tar.gz": tar_buf.getvalue()}

    monkeypatch.setattr(_net.urllib.request, "urlopen", _fake_urlopen(payloads))
    root = download_pdmx.fetch(root=tmp_path)

    assert (root / "PDMX.csv").exists()
    assert (root / "mxl" / "a" / "song.mxl").read_bytes() == b"<score/>"


def test_download_pdmx_csv_only_skips_tarball(tmp_path, monkeypatch):
    seen = []

    def _open(url, *a, **k):
        seen.append(url.split("/files/")[1].split("?")[0])
        return _fake_urlopen({"PDMX.csv": b"title,mxl\n"})(url)

    monkeypatch.setattr(_net.urllib.request, "urlopen", _open)
    download_pdmx.fetch(root=tmp_path, csv_only=True)

    assert seen == ["PDMX.csv"]  # never touched mxl.tar.gz
    assert not (tmp_path / "mxl.tar.gz").exists()


def test_row_to_entry_matches_real_pdmx_columns():
    # A row shaped like the actual Zenodo PDMX.csv: ./-prefixed path, "NA" nulls,
    # song_name cleaner than title, composer_name fuller than artist_name.
    row = {
        "mxl": "./mxl/1/11/Qm.mxl",
        "song_name": "I shall be no stranger there",
        "title": "I shall be no stranger there - W. J. Kirkpatrick",
        "artist_name": "W. J. Kirkpatrick",
        "composer_name": "William James Kirkpatrick",
        "genres": "classical",
        "subtitle": "NA",
        "n_notes": "360",
        "license_conflict": "False",
    }
    e = ingest._row_to_entry(row)
    assert e["rel_path"] == "mxl/1/11/Qm.mxl"  # ./ stripped -> resolves under root
    assert e["title"] == "I shall be no stranger there"  # song_name, not title
    assert e["composer"] == "William James Kirkpatrick"  # composer_name preferred
    assert e["genre"] == "classical" and e["n_notes"] == 360


def test_row_to_entry_skips_license_conflict_true():
    assert ingest._row_to_entry({"mxl": "x.mxl", "license_conflict": "True"}) is None


def test_safe_extract_rejects_path_traversal(tmp_path):
    tar_path = tmp_path / "evil.tar.gz"
    with tarfile.open(tar_path, "w:gz") as tar:
        info = tarfile.TarInfo("../escape.mxl")
        info.size = 1
        tar.addfile(info, io.BytesIO(b"x"))
    with pytest.raises(ValueError, match="unsafe path"):
        download_pdmx._safe_extract(tar_path, tmp_path / "out")


# --- Categorization: instrument + solo ------------------------------------------

from app.library import categorize  # noqa: E402


def test_gm_instrument_name_strings_and_families():
    assert categorize.gm_instrument_name(40) == "Violin"
    assert categorize.gm_instrument_name(41) == "Viola"
    assert categorize.gm_instrument_name(42) == "Cello"
    assert categorize.gm_instrument_name(43) == "Contrabass"
    assert categorize.gm_instrument_name(0) == "Piano"  # GM family fallback
    assert categorize.gm_instrument_name(52) == "Choir"
    assert categorize.gm_instrument_name(73) == "Flute"
    assert categorize.gm_instrument_name(127) == "Effects"


def test_from_pdmx_tracks():
    assert categorize.from_pdmx_tracks("40-41-42", "3") == ("Violin, Viola, Cello", 0)
    assert categorize.from_pdmx_tracks("0", "1") == ("Piano", 1)
    assert categorize.from_pdmx_tracks("52-52-52-52", "4") == ("Choir", 0)  # deduped
    assert categorize.from_pdmx_tracks("", None) == (None, None)


def test_from_musicxml_part_list_and_solo_flag():
    one = (
        '<score-partwise><part-list><score-part id="P1">'
        "<part-name>Violin</part-name></score-part></part-list></score-partwise>"
    )
    assert categorize.from_musicxml(one) == ("Violin", 1)

    three = (
        "<score-partwise><part-list>"
        + "".join(
            f'<score-part id="P{i}"><instrument-name>{n}</instrument-name></score-part>'
            for i, n in ((1, "Violin"), (2, "Viola"), (3, "Cello"))
        )
        + "</part-list></score-partwise>"
    )
    assert categorize.from_musicxml(three) == ("Violin, Viola, Cello", 3)
    assert (categorize.solo_flag(1), categorize.solo_flag(3), categorize.solo_flag(0)) == (1, 0, None)


def test_init_db_migrates_on_schema_change(tmp_path):
    import sqlite3

    conn = sqlite3.connect(tmp_path / "old.db")
    conn.execute("CREATE VIRTUAL TABLE scores USING fts5(title, composer)")  # pre-instrument schema
    conn.execute("INSERT INTO scores (title, composer) VALUES ('Old', 'Row')")
    conn.commit()

    catalog.init_db(conn)  # detects the column mismatch -> drops + recreates
    cols = {r[1] for r in conn.execute("PRAGMA table_info(scores)")}
    assert cols == set(catalog.COLUMNS)
    assert {"instrument", "is_solo"} <= cols
    rows, total = catalog.search(conn, "old", 1, 20)  # old data gone, no crash
    assert (rows, total) == ([], 0)
    conn.close()


@pytest.fixture
def categorized_pdmx(tmp_path, truth_xml, errors_xml, monkeypatch):
    """A PDMX dataset shaped like the real CSV (n_tracks/tracks) for filter tests."""
    root = tmp_path / "pdmx"
    _make_mxl(root / "violin.mxl", truth_xml)
    _make_mxl(root / "quartet.mxl", errors_xml)
    (root / "PDMX.csv").write_text(
        "song_name,composer_name,genres,n_tracks,tracks,mxl,license_conflict\n"
        "Caprice,Paganini,classical,1,40,violin.mxl,False\n"
        "Quartet,Haydn,classical,4,40-41-42-43,quartet.mxl,False\n",
        encoding="utf-8",
    )
    db = tmp_path / "library.db"
    monkeypatch.setenv("TENTACLE_LIBRARY_DB", str(db))
    ingest.ingest(root=root, db_path=db)
    return {"root": root, "db": db}


def test_pdmx_ingest_populates_instrument_and_solo(categorized_pdmx):
    conn = catalog.connect(categorized_pdmx["db"])
    try:
        rows = {r["title"]: r for r in catalog.search(conn, "", 1, 20)[0]}
        assert rows["Caprice"]["instrument"] == "Violin" and rows["Caprice"]["is_solo"] == 1
        assert rows["Quartet"]["instrument"] == "Violin, Viola, Cello, Contrabass"
        assert rows["Quartet"]["is_solo"] == 0
    finally:
        conn.close()


def test_search_filters_instrument_solo_genre(categorized_pdmx):
    conn = catalog.connect(categorized_pdmx["db"])
    try:
        rows, total = catalog.search(conn, "", 1, 20, instrument="violin", solo=True)
        assert total == 1 and rows[0]["title"] == "Caprice"

        rows, total = catalog.search(conn, "", 1, 20, solo=False)
        assert total == 1 and rows[0]["title"] == "Quartet"

        _, total = catalog.search(conn, "", 1, 20, genre="classical")
        assert total == 2
    finally:
        conn.close()


def test_search_endpoint_category_filters(tmp_path, monkeypatch, categorized_pdmx):
    from fastapi.testclient import TestClient

    from app import main

    original = REGISTRY.get("pdmx")
    register(PdmxProvider(root=categorized_pdmx["root"]))
    try:
        with TestClient(main.app) as client:
            body = client.get(
                "/library/search", params={"instrument": "violin", "solo": True}
            ).json()
    finally:
        if original is not None:
            register(original)

    assert body["total"] == 1
    score = body["results"][0]
    assert score["title"] == "Caprice"
    assert score["instrument"] == "Violin" and score["is_solo"] is True


def test_openscore_requires_musescore_cli(tmp_path, monkeypatch):
    from app.library import download_openscore

    monkeypatch.setattr(download_openscore, "find_mscore", lambda: None)
    with pytest.raises(RuntimeError, match="MuseScore"):
        download_openscore.fetch(root=tmp_path)  # gated before any network/clone


def test_cdn_cache_dedups_concurrent_misses(tmp_path, monkeypatch):
    """Two simultaneous cold fetches for the same score must collapse into ONE CDN
    fetch (per-ext lock + re-check), and cache a complete, uncorrupted file."""
    import gzip as _gzip
    import threading as _threading
    import urllib.request as _urlreq

    from app.library.providers import pdmx as pdmx_mod

    monkeypatch.setattr(pdmx_mod, "_CDN_CACHE", tmp_path / "cache")
    monkeypatch.setenv("TENTACLE_SCORES_CDN", "https://cdn.test/")
    xml = b"<score-partwise/>"
    calls = {"n": 0}
    calls_lock = _threading.Lock()

    class _FakeResp:
        headers = {"Content-Encoding": "gzip"}
        def read(self):
            with calls_lock:
                calls["n"] += 1
            _threading.Event().wait(0.05)  # widen the race window
            return _gzip.compress(xml)
        def __enter__(self):
            return self
        def __exit__(self, *a):
            return False

    monkeypatch.setattr(_urlreq, "urlopen", lambda *a, **k: _FakeResp())

    provider = pdmx_mod.PdmxProvider()
    row = {"ext_id": "abc123"}
    results: list = []
    barrier = _threading.Barrier(2)

    def worker():
        barrier.wait()  # both threads enter the cold path together
        results.append(provider._cdn_cache_path(row))

    threads = [_threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert calls["n"] == 1, f"expected a single CDN fetch, got {calls['n']}"
    assert results[0] == results[1] and results[0] is not None
    assert results[0].read_bytes() == xml


def test_the_count_cache_cannot_hand_one_catalog_another_catalogs_total(tmp_path, monkeypatch, truth_xml):
    """The cache was keyed on id(conn), and CPython recycles an object's id the moment
    it is collected — so a fresh connection to a different scratch catalog could inherit
    a closed one's id, data_version and total_changes and be handed its count.
    test_search_spans_sources reported 10 rows in a 2-row catalog on CI once the venv's
    allocation pattern shifted. Force every id to collide and the file name in the key
    has to be what keeps the two apart."""
    monkeypatch.setattr(catalog, "id", lambda _o: 4242, raising=False)  # shadows the builtin in the module

    a = tmp_path / "a.db"
    b = tmp_path / "b.db"
    root = tmp_path / "pdmx"
    _make_mxl(root / "one.mxl", truth_xml)
    _make_mxl(root / "two.mxl", truth_xml)
    (root / "PDMX.csv").write_text(
        "title,genres,mxl,is_license_conflict\nOne,exercise,one.mxl,0\nTwo,exercise,two.mxl,0\n",
        encoding="utf-8",
    )
    ingest.ingest(root=root, db_path=a)  # two rows in A, none in B
    catalog.connect(b).close()  # B's schema exists too, so both connects below are no-op inits:
    # same data_version, same total_changes, and (forced) the same id — every part of the
    # old key equal, which is exactly the collision CI hit.

    ca = catalog.connect(a)
    try:
        assert catalog.search(ca, "", 1, 50)[1] == 2
    finally:
        ca.close()
    cb = catalog.connect(b)
    try:
        assert catalog.search(cb, "", 1, 50)[1] == 0, "B was handed A's cached count"
    finally:
        cb.close()


def test_the_row_cache_cannot_hand_one_catalog_another_catalogs_row(tmp_path, monkeypatch, truth_xml):
    """The count cache's fix, for the row cache beside it, which was keyed the same way
    and left as it was. This one feeds every provider's get() and musicxml_path(), so a
    recycled connection id hands one catalog another's rel_path, not merely its total."""
    monkeypatch.setattr(catalog, "id", lambda _o: 4242, raising=False)  # shadows the builtin in the module

    a = tmp_path / "a.db"
    b = tmp_path / "b.db"
    root = tmp_path / "pdmx"
    _make_mxl(root / "one.mxl", truth_xml)
    (root / "PDMX.csv").write_text(
        "title,genres,mxl,is_license_conflict\nOne,exercise,one.mxl,0\n", encoding="utf-8"
    )
    ingest.ingest(root=root, db_path=a)  # one row in A, none in B
    catalog.connect(b).close()

    ca = catalog.connect(a)
    try:
        uid = catalog.search(ca, "", 1, 50)[0][0]["uid"]
        assert catalog.get(ca, uid) is not None
    finally:
        ca.close()
    cb = catalog.connect(b)
    try:
        assert catalog.get(cb, uid) is None, "B was handed A's cached row"
    finally:
        cb.close()
