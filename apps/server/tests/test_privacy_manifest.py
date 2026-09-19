"""The App Store privacy manifests claim what the code collects — no more, no less.

`PrivacyInfo.xcprivacy` is a plist Apple reads at submission and shows on the App
Store's privacy label. It is hand-written, sits in the iOS tree that nothing in CI
compiles, and drifts in both directions: it once claimed Performance Data (Sentry
tracing) that `src/boot/sentry.ts` has had switched off since day one, while saying
nothing about the username every account carries and every classroom roster shows.
An over-claim tells parents the app watches more than it does; an under-claim is a
false privacy label, which is a rejection or worse. Neither has a compiler.

These tests parse the three manifests (app, share extension, widget) and hold the
app's collected-data list to the two facts the code decides.
"""
from __future__ import annotations

import plistlib
import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]

APP_MANIFEST = "apps/app/ios/App/App/PrivacyInfo.xcprivacy"
EXTENSION_MANIFESTS = (
    "apps/app/ios/App/ShareExtension/PrivacyInfo.xcprivacy",
    "apps/app/ios/App/TentacleWidget/PrivacyInfo.xcprivacy",
)
SENTRY_INIT = "apps/app/src/boot/sentry.ts"

_TRACES = re.compile(r"tracesSampleRate:\s*([0-9.]+)")


def _manifest(rel: str) -> dict:
    path = REPO / rel
    if not path.is_file():  # pragma: no cover - the manifests are tracked
        pytest.skip(f"{rel} not present")
    with path.open("rb") as fh:
        return plistlib.load(fh)


def _collected(manifest: dict) -> dict[str, dict]:
    return {
        entry["NSPrivacyCollectedDataType"]: entry
        for entry in manifest.get("NSPrivacyCollectedDataTypes", [])
    }


def _traces_sample_rate() -> float:
    src = (REPO / SENTRY_INIT).read_text(encoding="utf-8")
    m = _TRACES.search(src)
    assert m, f"{SENTRY_INIT} no longer sets tracesSampleRate explicitly — the manifest cannot be checked against it"
    return float(m.group(1))


def test_performance_data_is_claimed_exactly_when_sentry_traces():
    """Sentry's Performance Data is transactions, launch timings and hangs — sent only
    when tracesSampleRate is above 0 (or profiling / replay is on, which this app never
    enables). The manifest claimed it while the rate was 0 for the life of the file. If
    someone turns tracing on, this fails the other way until the claim comes back."""
    claimed = "NSPrivacyCollectedDataTypePerformanceData" in _collected(_manifest(APP_MANIFEST))
    traces = _traces_sample_rate() > 0
    assert claimed == traces, (
        f"{APP_MANIFEST} {'claims' if claimed else 'does not claim'} Performance Data but "
        f"{SENTRY_INIT} has tracesSampleRate {'above' if traces else 'at'} 0 — the manifest "
        "must say what Sentry actually sends"
    )


def test_the_username_is_declared_as_a_linked_non_tracking_user_id():
    """Every account has a username: chosen at sign-up, on the profile, the leaderboard
    and the roster a teacher sees, sent with every authenticated request. Apple's type
    for a screen name or account id is User ID, and it is the one the manifest had left
    out — while declaring the real name and the email next to it."""
    entry = _collected(_manifest(APP_MANIFEST)).get("NSPrivacyCollectedDataTypeUserID")
    assert entry is not None, f"{APP_MANIFEST} does not declare NSPrivacyCollectedDataTypeUserID"
    assert entry["NSPrivacyCollectedDataTypeLinked"] is True, "the username IS the account"
    assert entry["NSPrivacyCollectedDataTypeTracking"] is False, "nothing here is used for tracking"
    assert entry["NSPrivacyCollectedDataTypePurposes"] == [
        "NSPrivacyCollectedDataTypePurposeAppFunctionality"
    ]


def test_every_collected_entry_is_complete_and_nothing_tracks():
    """A collected-data dict missing one of its four keys is a manifest Apple's scanner
    reports as malformed, and NSPrivacyTracking is false at the top, so no entry may
    contradict it below."""
    manifest = _manifest(APP_MANIFEST)
    assert manifest["NSPrivacyTracking"] is False
    assert manifest["NSPrivacyTrackingDomains"] == []
    for kind, entry in _collected(manifest).items():
        assert set(entry) == {
            "NSPrivacyCollectedDataType",
            "NSPrivacyCollectedDataTypeLinked",
            "NSPrivacyCollectedDataTypeTracking",
            "NSPrivacyCollectedDataTypePurposes",
        }, kind
        assert entry["NSPrivacyCollectedDataTypeTracking"] is False, kind
        assert entry["NSPrivacyCollectedDataTypePurposes"], kind


@pytest.mark.parametrize("rel", EXTENSION_MANIFESTS)
def test_the_extensions_collect_nothing(rel):
    """The share extension moves a PDF into the App Group and hands off; the widget reads
    a snapshot the app wrote. Neither has a network stack or an account, so a collected-
    data claim in either would be an over-claim copied from the app's manifest."""
    manifest = _manifest(rel)
    assert manifest["NSPrivacyTracking"] is False, rel
    assert manifest.get("NSPrivacyCollectedDataTypes", []) == [], rel
