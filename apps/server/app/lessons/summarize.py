"""Correct + summarize a lesson transcript with Claude.

Two jobs in one call: (1) fix speech-to-text errors, ESPECIALLY misheard musical
terms, using the string glossary as ground truth, while PRESERVING the languages
actually spoken (never translate a bilingual lesson into English); (2) structure
what happened into a headline, topics, teacher feedback, a practice checklist,
and the pieces/terms mentioned.

Missing ANTHROPIC_API_KEY raises ``SummaryUnavailable`` (clean 503 upstream).
"""

from __future__ import annotations

import json
import os

from .glossary import GLOSSARY_HINT
from .model import LessonSummary, Transcript

_MODEL = os.environ.get("TENTACLE_LESSON_MODEL", "claude-sonnet-5")
_MAX_TOKENS = 4096

_SYSTEM = (
    "You process transcripts of one-on-one music lessons (violin/strings). "
    "You will receive a raw, possibly multilingual speech-to-text transcript that "
    "may contain errors. Do two things and return ONLY JSON.\n"
    "1) Produce corrected_transcript: fix transcription errors, ESPECIALLY musical "
    "terms, using the provided glossary as ground truth (e.g. 'soul gee' -> 'sul G'). "
    "PRESERVE the original spoken language(s) exactly — if the teacher spoke two "
    "languages, keep both; never translate.\n"
    "2) Summarize the lesson from the corrected transcript.\n"
    "Return a JSON object with keys: corrected_transcript (string), headline "
    "(string, one line), topics (array of strings), teacher_feedback (array of "
    "strings — concrete things the teacher told the student to change), "
    "practice_checklist (array of strings — actionable homework), pieces (array of "
    "strings — works/composers named), terms (array of strings — musical terms used, "
    "normalized like 'sul G'). Use [] for anything absent. No prose outside the JSON."
)


class SummaryUnavailable(RuntimeError):
    """No LLM is configured (missing API key)."""


class SummaryError(RuntimeError):
    """The LLM call failed or returned unusable output."""


def correct_and_summarize(transcript: Transcript) -> LessonSummary:
    key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if not key:
        raise SummaryUnavailable(
            "lesson summarization is not configured on this server (set ANTHROPIC_API_KEY)")
    try:
        import anthropic
    except ImportError as e:  # pragma: no cover
        raise SummaryUnavailable("anthropic SDK not installed") from e

    langs = ", ".join(transcript.languages) or "unknown"
    user = (
        f"{GLOSSARY_HINT}\n\nDetected language(s): {langs}.\n\n"
        f"Raw transcript:\n\"\"\"\n{transcript.text}\n\"\"\""
    )
    try:
        client = anthropic.Anthropic(api_key=key)
        msg = client.messages.create(
            model=_MODEL, max_tokens=_MAX_TOKENS, system=_SYSTEM,
            messages=[{"role": "user", "content": user}],
        )
        raw = "".join(getattr(b, "text", "") for b in msg.content).strip()
    except Exception as e:  # noqa: BLE001 - SDK/network
        raise SummaryError(f"summarization failed: {e}") from e

    data = _extract_json(raw)
    if data is None:
        raise SummaryError("summarizer returned no parseable JSON")
    return _to_summary(data)


def _extract_json(text: str) -> dict | None:
    """Parse the model's JSON, tolerating stray prose or a ```json fence."""
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    start, end = text.find("{"), text.rfind("}")
    if 0 <= start < end:
        try:
            return json.loads(text[start:end + 1])
        except json.JSONDecodeError:
            return None
    return None


def _to_summary(data: dict) -> LessonSummary:
    def strlist(k: str) -> list[str]:
        v = data.get(k)
        return [str(x).strip() for x in v if str(x).strip()] if isinstance(v, list) else []

    return LessonSummary(
        corrected_transcript=str(data.get("corrected_transcript") or "").strip(),
        headline=str(data.get("headline") or "").strip(),
        topics=strlist("topics"),
        teacher_feedback=strlist("teacher_feedback"),
        practice_checklist=strlist("practice_checklist"),
        pieces=strlist("pieces"),
        terms=strlist("terms"),
        engine=f"lesson-summary:{_MODEL}",
    )
