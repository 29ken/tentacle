from pathlib import Path

import pytest

from app.omr.accuracy import compare_musicxml
from app.omr.engines import OemerEngine, StubEngine
from app.omr.pipeline import run_pipeline


def test_pipeline_with_clean_stub_produces_no_flags(truth_xml, tmp_path, tiny_png_path):
    engine = StubEngine(truth_xml)
    out = tmp_path / "result.musicxml"
    result = run_pipeline(tiny_png_path, engine, instrument="violin", out_path=out)
    assert result.engine == "stub"
    assert result.flagged_measures == []
    assert Path(result.musicxml_path).exists()
    # Round-tripped output still matches ground truth note-for-note.
    assert compare_musicxml(truth_xml, result.musicxml).note_accuracy == 1.0


def test_pipeline_with_errored_stub_flags_the_bad_measure(errors_xml, tiny_png_path):
    engine = StubEngine(errors_xml)
    # enable_repair defaults True, but with no API key + no injected client it's a
    # clean no-op, so the bad measure stays flagged for human review.
    result = run_pipeline(tiny_png_path, engine, instrument="violin")
    assert 2 in result.flagged_measures
    assert result.repaired_measures == []
    assert any(i.rule == "measure_duration" for i in result.issues)


def test_pipeline_repair_clears_flag_with_injected_client(errors_xml, tiny_png_path):
    # End-to-end: a flagged measure gets repaired by the (faked) Claude client,
    # and the pipeline re-validates so the final flagged list reflects the fix.
    import json

    good = {
        "notes": [
            {"midi": 67, "duration_ql": 1.0}, {"midi": 69, "duration_ql": 1.0},
            {"midi": 71, "duration_ql": 1.0}, {"midi": 72, "duration_ql": 1.0},
        ],
        "confidence": 0.95, "reasoning": "fill the bar",
    }

    class _Text:
        type = "text"
        def __init__(self, t): self.text = t

    class _Resp:
        content = [_Text(json.dumps(good))]

    class _Msgs:
        def create(self, **kw): return _Resp()

    class _Client:
        messages = _Msgs()

    result = run_pipeline(
        tiny_png_path, StubEngine(errors_xml), instrument="violin", repair_client=_Client()
    )
    assert result.repaired_measures == [2]
    assert result.flagged_measures == []


def test_oemer_engine_reports_availability():
    # oemer is installed in this environment; the package should be importable.
    # If absent (e.g. CI without the ML stack), the engine must say so cleanly.
    engine = OemerEngine()
    assert isinstance(engine.available(), bool)


def test_oemer_rejects_unsupported_format(tmp_path):
    # A PDF (or any non-raster) must fail fast with a clear message, not a cryptic
    # OpenCV crash deep inside the engine.
    from app.omr.engines import OmrEngineError

    pdf = tmp_path / "score.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    engine = OemerEngine()
    if not engine.available():
        pytest.skip("oemer not installed")
    with pytest.raises(OmrEngineError, match="unsupported input format"):
        engine.run(pdf)
