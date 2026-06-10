"""Tests for the remote OMR engine (commercial API adapter).

No network: monkeypatch the module's _upload/_get to return canned responses, so
we cover the three response shapes (direct XML, JSON-inline, JSON-URL) plus
failure and graceful unavailability — without calling the real service.
"""

import json

import pytest

from app.omr import remote
from app.omr.engines import EngineUnavailableError, OmrEngineError
from app.omr.remote import RemoteOmrEngine


def test_unavailable_without_key(monkeypatch, tiny_png_path):
    monkeypatch.delenv("TENTACLE_OMR_REMOTE_KEY", raising=False)
    monkeypatch.delenv("SHEETMUSICMANAGER_API_KEY", raising=False)
    engine = RemoteOmrEngine()
    assert engine.available() is False
    with pytest.raises(EngineUnavailableError):
        engine.run(tiny_png_path)


def test_direct_xml_response(monkeypatch, tiny_png_path, truth_xml):
    monkeypatch.setattr(remote, "_upload", lambda *a, **k: (200, "application/xml", truth_xml.encode()))
    res = RemoteOmrEngine(api_key="k").run(tiny_png_path)
    assert res.engine == "remote"
    assert "score-partwise" in res.musicxml


def test_json_inline_musicxml(monkeypatch, tiny_png_path, truth_xml):
    payload = json.dumps({"status": "done", "musicxml": truth_xml}).encode()
    monkeypatch.setattr(remote, "_upload", lambda *a, **k: (200, "application/json", payload))
    res = RemoteOmrEngine(api_key="k").run(tiny_png_path)
    assert "score-partwise" in res.musicxml


def test_json_result_url_is_fetched(monkeypatch, tiny_png_path, truth_xml):
    payload = json.dumps({"musicxml_url": "https://api.example.com/r/123.musicxml"}).encode()
    monkeypatch.setattr(remote, "_upload", lambda *a, **k: (200, "application/json", payload))
    monkeypatch.setattr(remote, "_get", lambda url, key, timeout: truth_xml.encode())
    res = RemoteOmrEngine(api_key="k").run(tiny_png_path)
    assert "score-partwise" in res.musicxml


def test_http_error_raises(monkeypatch, tiny_png_path):
    monkeypatch.setattr(remote, "_upload", lambda *a, **k: (402, "text/plain", b"quota exceeded"))
    with pytest.raises(OmrEngineError, match="HTTP 402"):
        RemoteOmrEngine(api_key="k").run(tiny_png_path)


def test_unrecognized_json_raises_with_keys(monkeypatch, tiny_png_path):
    payload = json.dumps({"job_id": "abc", "state": "queued"}).encode()
    monkeypatch.setattr(remote, "_upload", lambda *a, **k: (200, "application/json", payload))
    with pytest.raises(OmrEngineError, match="job_id"):
        RemoteOmrEngine(api_key="k").run(tiny_png_path)
