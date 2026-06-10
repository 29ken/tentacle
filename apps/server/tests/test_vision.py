"""Tests for the vision OMR engine (the AI-reads-the-page method).

No network: a fake Anthropic client returns a canned structured transcription,
so we verify the schema→MusicXML build, the request shape (image + structured
output actually sent), and graceful unavailability — without calling the API.
"""

import json

import pytest

from app.omr.accuracy import compare_musicxml
from app.omr.engines import EngineUnavailableError, OmrEngineError
from app.omr.musicxml import extract_measures, load_score
from app.omr.vision import VisionEngine, build_musicxml

# C-major scale, two 4/4 measures of quarter notes — matches the truth fixture.
_SCALE = {
    "time_signature": "4/4",
    "key_sharps": 0,
    "has_pickup": False,
    "measures": [
        {"notes": [{"midi": m, "duration_ql": 1.0} for m in (60, 62, 64, 65)]},
        {"notes": [{"midi": m, "duration_ql": 1.0} for m in (67, 69, 71, 72)]},
    ],
    "confidence": 0.97,
}


class _FakeText:
    type = "text"

    def __init__(self, text: str) -> None:
        self.text = text


class _FakeResp:
    def __init__(self, payload: dict) -> None:
        self.content = [_FakeText(json.dumps(payload))]


class _FakeMessages:
    def __init__(self, payload: dict) -> None:
        self._payload = payload
        self.calls: list[dict] = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return _FakeResp(self._payload)


class _FakeClient:
    def __init__(self, payload: dict) -> None:
        self.messages = _FakeMessages(payload)


def test_build_musicxml_from_transcription_round_trips(truth_xml):
    xml = build_musicxml(_SCALE)
    score = load_score(xml)
    assert len(extract_measures(score)) == 2
    # Built MusicXML matches the ground-truth scale note-for-note.
    assert compare_musicxml(truth_xml, xml).note_accuracy == 1.0


def test_vision_engine_transcribes_image(tiny_png_path, truth_xml):
    engine = VisionEngine(client=_FakeClient(_SCALE))
    assert engine.available()
    result = engine.run(tiny_png_path)
    assert result.engine == "vision"
    assert compare_musicxml(truth_xml, result.musicxml).note_accuracy == 1.0


def test_vision_request_sends_image_and_structured_output(tiny_png_path):
    client = _FakeClient(_SCALE)
    VisionEngine(client=client, model="claude-opus-4-8").run(tiny_png_path)
    call = client.messages.calls[0]
    assert call["model"] == "claude-opus-4-8"
    content = call["messages"][0]["content"]
    kinds = [b["type"] for b in content]
    assert "image" in kinds and "text" in kinds          # the page IS sent to the model
    img = next(b for b in content if b["type"] == "image")
    assert img["source"]["type"] == "base64" and img["source"]["data"]
    assert call["output_config"]["format"]["type"] == "json_schema"
    assert call["output_config"]["effort"] == "high"     # opus-tier
    assert call["thinking"] == {"type": "adaptive"}


def test_vision_unavailable_without_key(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
    engine = VisionEngine()  # no injected client
    assert engine.available() is False
    with pytest.raises(EngineUnavailableError):
        engine.run("whatever.png")


def test_ensemble_uses_vision_as_primary(tiny_png_path, truth_xml, errors_xml):
    # Vision (clean scale) leads; a weaker engine (errored stub) is the cross-check.
    # The combined read should follow vision and validate cleanly.
    from app.omr.engines import StubEngine
    from app.omr.musicxml import load_score
    from app.omr.reconcile import EnsembleEngine
    from app.omr.validators import flagged_measures, validate

    ensemble = EnsembleEngine([VisionEngine(client=_FakeClient(_SCALE)), StubEngine(errors_xml)])
    result = ensemble.run(tiny_png_path)
    assert result.engine.startswith("ensemble(vision")
    assert flagged_measures(validate(load_score(result.musicxml))) == []
    assert compare_musicxml(truth_xml, result.musicxml).note_accuracy == 1.0


def test_vision_raises_on_empty_transcription(tiny_png_path):
    empty = {"time_signature": "4/4", "key_sharps": 0, "has_pickup": False,
             "measures": [], "confidence": 0.1}
    engine = VisionEngine(client=_FakeClient(empty))
    with pytest.raises(OmrEngineError, match="no measures"):
        engine.run(tiny_png_path)
