"""Tests for OMR engines: Audiveris subprocess plumbing + ensemble voting.

The JVM Audiveris binary isn't present in CI, so we test the parts that don't
need it: launcher discovery, MusicXML export extraction (plain + compressed),
and graceful unavailability. The ensemble's measure-level voting is tested
end-to-end with StubEngines.
"""

import zipfile

import pytest

from app.omr.engines import (
    AudiverisEngine,
    EngineUnavailableError,
    StubEngine,
    _discover_audiveris,
    _read_musicxml_export,
)


def test_audiveris_unavailable_without_config(monkeypatch):
    monkeypatch.delenv("AUDIVERIS_CMD", raising=False)
    monkeypatch.delenv("AUDIVERIS_PATH", raising=False)
    monkeypatch.setattr("app.omr.engines.shutil.which", lambda _: None)
    assert _discover_audiveris() is None
    engine = AudiverisEngine(cmd=None)
    assert engine.available() is False


def test_audiveris_discovery_from_env_jar(monkeypatch, tmp_path):
    jar = tmp_path / "audiveris.jar"
    jar.write_bytes(b"fake")
    monkeypatch.delenv("AUDIVERIS_CMD", raising=False)
    monkeypatch.setenv("AUDIVERIS_PATH", str(jar))
    cmd = _discover_audiveris()
    assert cmd == ["java", "-jar", str(jar)]


def test_audiveris_discovery_from_explicit_cmd(monkeypatch):
    monkeypatch.setenv("AUDIVERIS_CMD", "java -jar /opt/audiveris.jar")
    assert _discover_audiveris() == ["java", "-jar", "/opt/audiveris.jar"]


def test_audiveris_run_raises_when_unavailable(tmp_path):
    img = tmp_path / "page.png"
    img.write_bytes(b"x")
    engine = AudiverisEngine(cmd=None)
    with pytest.raises(EngineUnavailableError):
        engine.run(img)


def test_read_plain_musicxml_export(tmp_path, truth_xml):
    (tmp_path / "score.musicxml").write_text(truth_xml, encoding="utf-8")
    out = _read_musicxml_export(tmp_path)
    assert out is not None and "score-partwise" in out


def test_read_compressed_mxl_export(tmp_path, truth_xml):
    mxl = tmp_path / "score.mxl"
    container = (
        '<?xml version="1.0"?><container><rootfiles>'
        '<rootfile full-path="myscore.xml"/></rootfiles></container>'
    )
    with zipfile.ZipFile(mxl, "w") as zf:
        zf.writestr("META-INF/container.xml", container)
        zf.writestr("myscore.xml", truth_xml)
    out = _read_musicxml_export(tmp_path)
    assert out is not None and "score-partwise" in out


def test_read_export_returns_none_when_empty(tmp_path):
    assert _read_musicxml_export(tmp_path) is None


# --- ensemble reconciliation / voting ---

from app.omr.accuracy import compare_musicxml
from app.omr.engines import OmrEngineError, OmrResult
from app.omr.musicxml import load_score
from app.omr.reconcile import EnsembleEngine, reconcile
from app.omr.validators import flagged_measures, validate


def test_reconcile_single_result_is_passthrough(truth_xml):
    combined, report = reconcile([OmrResult(truth_xml, "oemer")])
    assert report.engines == ["oemer"]
    assert "score-partwise" in combined


def test_reconcile_votes_in_cleaner_measure(truth_xml, errors_xml):
    # Primary (oemer) has a broken measure 2; the secondary (audiveris) reads it
    # cleanly. Voting should override measure 2 and clear the structural flag.
    bad = OmrResult(errors_xml, "oemer")
    good = OmrResult(truth_xml, "audiveris")
    combined, report = reconcile([bad, good])
    assert report.overrides == [2]
    assert report.votes[2] == "audiveris"
    assert flagged_measures(validate(load_score(combined))) == []
    # And it's strictly closer to ground truth than the bad read alone.
    assert (
        compare_musicxml(truth_xml, combined).note_accuracy
        > compare_musicxml(truth_xml, errors_xml).note_accuracy
    )


def test_reconcile_keeps_primary_on_tie(truth_xml):
    # Two equally-clean reads -> primary always wins (no spurious overrides).
    _, report = reconcile([OmrResult(truth_xml, "oemer"), OmrResult(truth_xml, "audiveris")])
    assert report.overrides == []
    assert set(report.votes.values()) == {"oemer"}


def test_ensemble_engine_combines_available_engines(truth_xml, errors_xml, tiny_png_path):
    ens = EnsembleEngine([StubEngine(errors_xml), StubEngine(truth_xml)])
    assert ens.available()
    res = ens.run(tiny_png_path)
    assert res.engine.startswith("ensemble(")
    assert flagged_measures(validate(load_score(res.musicxml))) == []


class _DeadEngine:
    name = "dead"

    def available(self) -> bool:
        return True

    def run(self, image_path, on_progress=None):
        raise OmrEngineError("boom")


def test_ensemble_survives_one_engine_failing(truth_xml, tiny_png_path):
    # A crashing engine is dropped; a working one still carries the result.
    ens = EnsembleEngine([_DeadEngine(), StubEngine(truth_xml)])
    res = ens.run(tiny_png_path)
    assert "stub" in res.engine
    assert any("dead failed" in w for w in res.warnings)


def test_ensemble_raises_when_all_fail(tiny_png_path):
    ens = EnsembleEngine([_DeadEngine(), _DeadEngine()])
    with pytest.raises(OmrEngineError):
        ens.run(tiny_png_path)


def test_oemer_runner_patches_gen_sfns_to_be_non_fatal(monkeypatch):
    """The _oemer_runner shim makes oemer's key-accidental binding non-fatal.

    Stock oemer raises SfnNoteGroupMismatch (aborting the whole page) when a
    detected key-signature accidental is nearest a notehead in a different group.
    Importing the runner monkeypatches gen_sfns to skip the binding instead, so
    the conversion can complete. Regression guard for that patch.
    """
    pytest.importorskip("oemer")
    import importlib

    importlib.import_module("app.omr._oemer_runner")  # applies the patch on import
    from oemer import symbol_extraction as se

    assert se.gen_sfns.__name__ == "tolerant_gen_sfns"

    # Recreate the exact failing condition: accidental group (2) != note group (1).
    class _FakeNote:
        track = 0
        group = 1
        sfn = None

    notes = {159: _FakeNote()}

    class _St:
        track = 0
        group = 2

    monkeypatch.setattr(se.layers, "get_layer", lambda name: {"note_id": object(), "notes": notes}[name])
    monkeypatch.setattr(se, "find_closest_staffs", lambda x, y: (_St(), None))
    monkeypatch.setattr(se, "get_center", lambda box: (10, 10))
    monkeypatch.setattr(se, "get_nearby_note_id", lambda box, m: 159)

    sfns = se.gen_sfns([(0, 0, 5, 5)], ["sharp"])  # must NOT raise

    assert len(sfns) == 1
    assert notes[159].sfn is None  # mismatched accidental left unbound, not crashing
