"""Lessons pipeline: parsing, LLM-output handling, and the /lessons/process API
(external providers mocked, and the shared community-auth dependency overridden —
so these run offline with no real network, keys, or database)."""

import pytest
from fastapi.testclient import TestClient

from app import main
from app.community.api import current_user
from app.lessons import api as lessons_api
from app.lessons import summarize as summ
from app.lessons.model import LessonSummary, Transcript, TranscriptSegment
from app.lessons.summarize import _extract_json, _to_summary
from app.lessons.transcribe import TranscriptionUnavailable, _parse_gladia

AUTH = {"Authorization": "Bearer test"}


@pytest.fixture()
def client():
    # Bypass community auth (its own tests cover it; it needs the real DB) so the
    # lesson pipeline is tested in isolation.
    main.app.dependency_overrides[current_user] = lambda: {"id": 1, "username": "t"}
    try:
        with TestClient(main.app) as c:
            yield c
    finally:
        main.app.dependency_overrides.pop(current_user, None)


# --- unit: transcript parsing + LLM output handling --------------------------


def test_parse_gladia_extracts_segments_and_languages():
    result = {"transcription": {
        "full_transcript": "Play sul G. もっとゆっくり.",
        "languages": ["en", "ja"],
        "utterances": [
            {"start": 0.0, "end": 2.5, "text": "Play sul G.", "language": "en", "speaker": "teacher"},
            {"start": 2.5, "end": 4.0, "text": "もっとゆっくり.", "language": "ja", "speaker": "teacher"},
        ],
    }}
    tr = _parse_gladia(result)
    assert tr.provider == "gladia@v2"
    assert tr.languages == ["en", "ja"]           # code-switching preserved
    assert len(tr.segments) == 2
    assert tr.segments[0].text == "Play sul G." and tr.segments[0].start_s == 0.0
    assert tr.segments[1].language == "ja"


def test_extract_json_tolerates_fenced_or_noisy_output():
    assert _extract_json('{"a": 1}') == {"a": 1}
    assert _extract_json('here you go:\n```json\n{"a": 2}\n```')["a"] == 2
    assert _extract_json("no json here") is None


def test_to_summary_coerces_lists():
    s = _to_summary({"headline": "Bow distribution",
                     "topics": ["détaché", 123, "  "],
                     "practice_checklist": ["slow scales"],
                     "not_a_field": "ignored"})
    assert isinstance(s, LessonSummary)
    assert s.headline == "Bow distribution"
    assert s.topics == ["détaché", "123"]         # stringified, blanks dropped
    assert s.practice_checklist == ["slow scales"]


# --- API flow -----------------------------------------------------------------


def test_process_pipeline_returns_transcript_and_summary(client, monkeypatch):
    fake_tr = Transcript(
        text="Play sul G, then shift to third position.",
        segments=[TranscriptSegment(0.0, 3.0, "Play sul G, then shift to third position.",
                                    "en", "teacher")],
        languages=["en"], provider="gladia@v2")
    fake_sum = LessonSummary(
        corrected_transcript="Play sul G, then shift to third position.",
        headline="Shifting on the G string",
        topics=["sul G", "shifting"], teacher_feedback=["keep the thumb loose"],
        practice_checklist=["slow shifts 1st->3rd on G"], pieces=[], terms=["sul G"],
        engine="lesson-summary:test")
    monkeypatch.setattr(lessons_api, "transcribe", lambda data, name: fake_tr)
    monkeypatch.setattr(lessons_api, "correct_and_summarize", lambda tr: fake_sum)

    r = client.post("/lessons/process", headers=AUTH,
                    files={"audio": ("lesson.m4a", b"fake-audio-bytes", "audio/m4a")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["transcript"]["languages"] == ["en"]
    assert body["summary"]["headline"] == "Shifting on the G string"
    assert "sul G" in body["summary"]["terms"]
    assert body["duration_s"] == 3.0


def test_process_reports_unconfigured_provider_as_503(client, monkeypatch):
    def boom(data, name):
        raise TranscriptionUnavailable("set GLADIA_API_KEY")
    monkeypatch.setattr(lessons_api, "transcribe", boom)
    r = client.post("/lessons/process", headers=AUTH,
                    files={"audio": ("l.m4a", b"x", "audio/m4a")})
    assert r.status_code == 503
    assert "GLADIA_API_KEY" in r.json()["detail"]


def test_process_rejects_empty_audio(client):
    r = client.post("/lessons/process", headers=AUTH,
                    files={"audio": ("l.m4a", b"", "audio/m4a")})
    assert r.status_code == 400


def test_summarize_without_any_key_is_unavailable(monkeypatch):
    for k in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY", "TENTACLE_LESSON_SUMMARIZER"):
        monkeypatch.delenv(k, raising=False)
    with pytest.raises(summ.SummaryUnavailable):
        summ.correct_and_summarize(Transcript(text="hi"))


def test_summarizer_provider_auto_selects_by_key(monkeypatch):
    for k in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY", "TENTACLE_LESSON_SUMMARIZER"):
        monkeypatch.delenv(k, raising=False)
    assert summ._resolve_provider() == ""                       # nothing configured
    monkeypatch.setenv("ANTHROPIC_API_KEY", "x")
    assert summ._resolve_provider() == "claude"
    monkeypatch.setenv("GEMINI_API_KEY", "y")
    assert summ._resolve_provider() == "gemini"                 # Gemini wins when both present
    monkeypatch.setenv("TENTACLE_LESSON_SUMMARIZER", "claude")
    assert summ._resolve_provider() == "claude"                 # explicit override wins
    # Model defaults per provider; TENTACLE_LESSON_MODEL overrides.
    assert summ._model_for("gemini") == "gemini-2.5-flash"
    monkeypatch.setenv("TENTACLE_LESSON_MODEL", "gemini-2.5-pro")
    assert summ._model_for("gemini") == "gemini-2.5-pro"
