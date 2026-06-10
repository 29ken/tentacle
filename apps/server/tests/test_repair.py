"""Tests for the Claude repair layer (accuracy layer 4).

No network: a fake Anthropic client returns a canned structured response, so we
exercise the splice-and-guard logic — the part that actually protects accuracy —
without calling the API. The guard (only keep a rewrite that strictly lowers the
measure's rule-violation weight) is the safety-critical behavior here.
"""

import json

import pytest

from app.omr.musicxml import load_score
from app.omr.repair import repair_flagged
from app.omr.validators import flagged_measures, validate

# Correct contents of measure 2 (G4 A4 B4 C5, four quarters in 4/4).
_GOOD_MEASURE_2 = {
    "notes": [
        {"midi": 67, "duration_ql": 1.0},
        {"midi": 69, "duration_ql": 1.0},
        {"midi": 71, "duration_ql": 1.0},
        {"midi": 72, "duration_ql": 1.0},
    ],
    "confidence": 0.95,
    "reasoning": "Restored the four quarter notes so the measure fills 4/4.",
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


def test_repair_fixes_flagged_measure(errors_xml):
    client = _FakeClient(_GOOD_MEASURE_2)
    fixed, report = repair_flagged(errors_xml, [2], instrument="violin", client=client)
    assert report.repaired == [2]
    # The structural flag is gone after repair.
    assert flagged_measures(validate(load_score(fixed))) == []


def test_repair_reverts_when_claude_does_not_improve(errors_xml):
    # Claude returns a still-broken measure (only 2 beats) -> guard must reject it,
    # leaving the original (still-flagged) measure untouched.
    bad_payload = {
        "notes": [{"midi": 67, "duration_ql": 1.0}, {"midi": 69, "duration_ql": 1.0}],
        "confidence": 0.4,
        "reasoning": "unsure",
    }
    client = _FakeClient(bad_payload)
    out, report = repair_flagged(errors_xml, [2], instrument="violin", client=client)
    assert report.repaired == []
    assert 2 in report.skipped
    assert 2 in flagged_measures(validate(load_score(out)))  # still flagged, not worsened


def test_repair_noop_without_flags(truth_xml):
    client = _FakeClient(_GOOD_MEASURE_2)
    out, report = repair_flagged(truth_xml, [], instrument="violin", client=client)
    assert report.attempted == []
    assert out == truth_xml
    assert client.messages.calls == []  # no API calls when nothing is flagged


def test_repair_skips_cleanly_without_api_key(errors_xml, monkeypatch):
    # No client injected, no key in env -> no-op, clear warning, input returned.
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
    out, report = repair_flagged(errors_xml, [2], instrument="violin")
    assert report.repaired == []
    assert any("repair skipped" in w for w in report.warnings)


def test_repair_survives_claude_error(errors_xml):
    class _BoomMessages:
        def create(self, **kwargs):
            raise RuntimeError("api down")

    class _BoomClient:
        messages = _BoomMessages()

    out, report = repair_flagged(errors_xml, [2], instrument="violin", client=_BoomClient())
    assert report.repaired == []
    assert 2 in report.skipped
    assert any("api down" in w for w in report.warnings)


def test_repair_request_uses_structured_output_and_opus(errors_xml):
    client = _FakeClient(_GOOD_MEASURE_2)
    repair_flagged(errors_xml, [2], instrument="violin", client=client, model="claude-opus-4-8")
    call = client.messages.calls[0]
    assert call["model"] == "claude-opus-4-8"
    assert call["output_config"]["format"]["type"] == "json_schema"
    assert call["output_config"]["effort"] == "high"      # opus-tier effort
    assert call["thinking"] == {"type": "adaptive"}
