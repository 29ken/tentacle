"""A provider's error text must not carry its API key anywhere it can be read.

app/llm.py has always had `_redact`, and its docstring says why: a provider error
echoes the failing request, and Google puts the key in the query string. But it was
only ever applied on the way to the *user-facing* string. Two other exits carried the
raw text:

  - the warning log in `call_llm`, which lands in CloudWatch — readable by far more
    principals than the SSM parameter the key is injected from;
  - the exception message built in lessons/summarize.py and transcribe.py, which
    becomes `jobs.update(error=...)` and is handed back verbatim by `Job.public()`.
"""

from __future__ import annotations

import logging

import pytest

from app.llm import Attempt, AllProvidersFailed, call_llm, describe_cause

# Shaped like the real thing (Google's is `?key=AIza...`), not a real credential.
FAKE_KEY = "AIzaSyD-ThisIsNotARealKeyJustShaped00000"
PROVIDER_MSG = (
    "400 Bad Request for url: "
    f"https://generativelanguage.googleapis.com/v1beta/models/x:generateContent?key={FAKE_KEY}"
)


def test_describe_cause_scrubs_a_key_shaped_query_parameter():
    out = describe_cause(RuntimeError(PROVIDER_MSG))
    assert FAKE_KEY not in out
    assert "redacted" in out


def test_call_llm_does_not_log_the_raw_provider_error(caplog):
    def boom():
        raise RuntimeError(PROVIDER_MSG)

    logger = logging.getLogger("tentacle.test.llm")
    with caplog.at_level(logging.WARNING, logger=logger.name):
        with pytest.raises(AllProvidersFailed):
            call_llm(
                "summary",
                [Attempt(provider="gemini", model="x", run=boom)],
                logger=logger,
            )

    logged = "\n".join(r.getMessage() for r in caplog.records)
    assert logged, "the failure should still be logged — just not with the key in it"
    assert FAKE_KEY not in logged
    assert "llm error" in logged


def test_the_failure_the_caller_sees_is_also_scrubbed():
    def boom():
        raise RuntimeError(PROVIDER_MSG)

    with pytest.raises(AllProvidersFailed) as exc:
        call_llm(
            "summary",
            [Attempt(provider="gemini", model="x", run=boom)],
            logger=logging.getLogger("tentacle.test.llm"),
        )
    assert FAKE_KEY not in str(exc.value)


def test_lesson_errors_carry_a_scrubbed_provider_message():
    """These strings become jobs.update(error=...), which Job.public() returns to the
    client — so this is a second, more direct exit than the log."""
    from app.lessons import summarize, transcribe

    src = summarize.__file__ and open(summarize.__file__, encoding="utf8").read()
    assert 'summarization failed: {e}' not in src, "raw provider text in a client-visible error"
    assert "describe_cause(e)" in src

    src = open(transcribe.__file__, encoding="utf8").read()
    assert 'transcription provider error: {e}' not in src
    assert "describe_cause(e)" in src
