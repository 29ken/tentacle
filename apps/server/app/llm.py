"""One thin place for LLM/provider calls: fallback + cost/latency/error logging.

Used by the lesson pipeline (Gladia transcribe → Gemini/Claude summarize) and
available to the student model when it grows an LLM engine. NOT a framework —
``call_llm()`` takes an ordered list of provider ``Attempt``s, tries them in
order, logs one structured line per attempt (provider, model, latency, tokens,
est. USD, ok/err), and returns the first success. A timeout is just another
exception, so it triggers the same fall-through as any error.

Keys still come from the environment (GLADIA_API_KEY, GEMINI_API_KEY /
GOOGLE_API_KEY, ANTHROPIC_API_KEY) — the ECS task def injects them from SSM
(/tentacle/gladia-api-key, /tentacle/gemini-api-key). This module touches no AWS.
"""

from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from typing import Callable

log = logging.getLogger("tentacle.llm")

# $ per 1M tokens (input, output), matched by model-id prefix. Only used to log a
# rough cost estimate alongside each call.
# ponytail: static price map, goes stale — bump when a model's price moves, or move
# cost accounting to a billing pipeline if this ever needs to be exact.
_PRICE = {
    "gemini-flash": (0.30, 2.50),
    "gemini-2.5-flash": (0.30, 2.50),
    "gemini-2.5-pro": (1.25, 10.00),
    "claude-sonnet": (3.00, 15.00),
    # Gladia is billed per audio-hour, not tokens → no entry; est_usd stays None
    # and cost_units carries the audio seconds instead.
}


@dataclass
class Attempt:
    """One provider try. ``run`` is a zero-arg callable that does the real call and
    returns a ``Result`` (or a bare value, which is wrapped). It should RAISE on
    failure so ``call_llm`` can fall through to the next attempt."""

    provider: str
    model: str
    run: Callable[[], object]


@dataclass
class Result:
    """A successful call. ``value`` is the provider payload; the token/cost fields
    feed the log line. ``provider``/``model`` are stamped by ``call_llm``."""

    value: object = None
    tokens_in: int | None = None
    tokens_out: int | None = None
    cost_units: float | None = None  # non-token cost driver, e.g. audio seconds
    provider: str = ""
    model: str = ""


class AllProvidersFailed(RuntimeError):
    """Every attempt raised. ``__cause__`` is the last provider's exception."""


# The reason a call died only ever existed in the CloudWatch line below, so a user
# staring at "all 1 providers failed" — and whoever they reported it to — had no way
# to tell a quota block from a dead model from a network blip without server access.
# The last provider's message rides along in the exception text instead.
_CAUSE_CHARS = 300           # a provider error body can be huge; a clause, not a dump
_SECRETish = re.compile(r"""(?ix)
    ( (?: api[-_]?key | key | token | secret | authorization | bearer )
      \s* [=:] \s* )
    ( ["']? [A-Za-z0-9\-._~+/]{8,} ["']? )
""")


def _redact(text: str) -> str:
    """Provider errors echo the failing request, which can carry the API key (Google
    puts it in the query string). This message reaches the end user, so scrub anything
    key-shaped before it leaves the server."""
    return _SECRETish.sub(r"\1<redacted>", text)


def describe_cause(err: BaseException | None) -> str:
    """A short, secret-free rendering of ``err`` for a user-facing message."""
    if err is None:
        return ""
    msg = " ".join(_redact(f"{type(err).__name__}: {err}").split())
    return msg[:_CAUSE_CHARS - 1] + "…" if len(msg) > _CAUSE_CHARS else msg


def _est_usd(model: str, tin: int | None, tout: int | None) -> float | None:
    for prefix, (pin, pout) in _PRICE.items():
        if model.startswith(prefix):
            return round(((tin or 0) * pin + (tout or 0) * pout) / 1_000_000, 6)
    return None


def call_llm(label: str, attempts: list[Attempt], *, logger: logging.Logger = log) -> Result:
    """Try each attempt in order; on any exception, log it and fall to the next.
    Return the first success as a ``Result`` (with ``provider``/``model`` set).
    Raise ``AllProvidersFailed`` (chained from the last error) if none succeed."""
    if not attempts:
        raise AllProvidersFailed(f"{label}: no providers to try")
    last: BaseException | None = None
    for i, a in enumerate(attempts):
        t0 = time.monotonic()
        try:
            r = a.run()
            if not isinstance(r, Result):
                r = Result(value=r)
            r.provider, r.model = a.provider, a.model
            dt_ms = (time.monotonic() - t0) * 1000
            logger.info(
                "llm ok label=%s provider=%s model=%s attempt=%d/%d latency_ms=%.0f "
                "tokens_in=%s tokens_out=%s cost_units=%s est_usd=%s",
                label, a.provider, a.model, i + 1, len(attempts), dt_ms,
                r.tokens_in, r.tokens_out, r.cost_units,
                _est_usd(a.model, r.tokens_in, r.tokens_out),
            )
            return r
        except Exception as e:  # noqa: BLE001 - provider/network/timeout → try next
            dt_ms = (time.monotonic() - t0) * 1000
            has_next = i + 1 < len(attempts)
            logger.warning(
                "llm error label=%s provider=%s model=%s attempt=%d/%d latency_ms=%.0f "
                "fallback=%s err=%s",
                # describe_cause, not the raw exception: the log is an egress too.
                # _redact exists because a provider error echoes the failing request
                # and Google puts the API key in the query string — and the key that
                # would land here comes from SSM, while CloudWatch is readable by far
                # more principals than that parameter is. Same call also bounds the
                # line, since a provider error body can run to kilobytes.
                label, a.provider, a.model, i + 1, len(attempts), dt_ms, has_next,
                describe_cause(e),
            )
            last = e
    cause = describe_cause(last)
    raise AllProvidersFailed(
        f"{label}: all {len(attempts)} providers failed"
        + (f" — last error: {cause}" if cause else "")
    ) from last


def _selfcheck() -> None:
    """Simulate a primary failure: assert fallback fires and a log line is emitted."""
    import io

    buf = io.StringIO()
    test_log = logging.getLogger("tentacle.llm.selfcheck")
    test_log.handlers[:] = [logging.StreamHandler(buf)]
    test_log.setLevel(logging.INFO)
    test_log.propagate = False

    def boom() -> Result:
        raise RuntimeError("primary down")

    primary = Attempt("gemini", "gemini-flash-latest", boom)
    secondary = Attempt("claude", "claude-sonnet-5",
                        lambda: Result(value="OK", tokens_in=1000, tokens_out=500))

    res = call_llm("selfcheck", [primary, secondary], logger=test_log)
    logs = buf.getvalue()

    assert res.value == "OK", res.value
    assert res.provider == "claude", res.provider          # fallback actually fired
    assert "provider=gemini" in logs and "fallback=True" in logs, logs
    assert "err=primary down" in logs, logs                # error logged
    assert "llm ok" in logs and "provider=claude" in logs, logs
    assert "est_usd=0.0105" in logs, logs                  # 1000*3 + 500*15 per 1M

    # All-fail path raises AllProvidersFailed, chained from the last error — and
    # SAYS what the last error was, so the reason isn't CloudWatch-only.
    try:
        call_llm("selfcheck2", [Attempt("gemini", "m", boom),
                                Attempt("claude", "m", boom)], logger=test_log)
    except AllProvidersFailed as e:
        assert isinstance(e.__cause__, RuntimeError), e.__cause__
        assert "primary down" in str(e), str(e)
    else:
        raise AssertionError("all-fail path did not raise")

    # The cause reaches an end user, so key-shaped text must not ride along —
    # Google puts the API key straight in the failing request's query string.
    leaked = describe_cause(RuntimeError("GET https://x/v1:gen?key=AIzaSyD-1234567890abc 400"))
    assert "AIzaSyD" not in leaked and "<redacted>" in leaked, leaked
    assert "400" in leaked, leaked                          # diagnosis survives redaction
    assert len(describe_cause(RuntimeError("x" * 5000))) <= _CAUSE_CHARS

    print("llm self-check OK")


if __name__ == "__main__":
    _selfcheck()
