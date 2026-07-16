"""Two-directional regression lock on the onset detector's false-positive behaviour.

``detect_onsets`` must do two things that pull against each other:
  * stay QUIET on sustained expressive tones (vibrato / bow-wobble amplitude
    modulation), which otherwise spawn a burst of false onsets that corrupt the
    auto-tempo fit — measured on real violin at 70-94 onsets for a 1-4 note tone;
  * still FIRE on every real re-articulation, including a re-bowed SAME-PITCH note
    (Twinkle D D / A A) and fast 60 ms notes.

A naive FP fix (pitch-continuity or aggressive min-spacing gate) buys precision on
the first by silently killing recall on the second. So this test locks BOTH floors
against the ``tests/onset_fp_bench`` ground truth: a future onset change that adds
false positives on expressive tones OR drops recall on real re-articulations fails
here. Baselines measured at write time (44.1k + 48k, librosa 0.11):

    FP set (16 sustained-tone takes, AM depth 0.16-0.54 x rate 5-11 Hz):
        mean precision 0.256   mean fp/tone 6.46   mean recall 1.000
    RECALL set (detached / repeated same-pitch / fast 60 ms):
        mean recall 0.995   min recall 0.969 (very_fast_60ms)   mean precision 1.000

Thresholds sit just inside those baselines so the lock catches a real regression
without tripping on numeric jitter. The FP *precision floor* + *fp/tone ceiling*
prevent more false positives; the FP-set *recall floor* prevents an over-aggressive
fix from suppressing the real note-starts along with the false ones; the RECALL-set
*recall floor* + *precision floor* protect the re-articulations themselves.
"""

from __future__ import annotations

import pytest

from tests.onset_fp_bench import fp_summary, recall_summary


@pytest.fixture(scope="module")
def fp():
    return fp_summary()


@pytest.fixture(scope="module")
def rc():
    return recall_summary()


def test_fp_set_reproduces_and_locks_false_positives(fp):
    """The AM sweep must keep reproducing the failure (so it stays a useful guard)
    AND a future onset change may not add MORE false positives than today."""
    # The sweep genuinely reproduces the real failure (precision collapses well below
    # the clean-tone ~1.0). If this ever climbs on its own the bench has gone stale.
    assert fp["mean_precision"] <= 0.60, (
        f"FP sweep no longer reproduces the failure: mean precision "
        f"{fp['mean_precision']:.3f} (expected ~0.26)"
    )
    # FP FLOOR (both views): precision may not drop / false-onsets may not rise.
    assert fp["mean_precision"] >= 0.23, (
        f"onset FALSE POSITIVES got worse: FP-set mean precision "
        f"{fp['mean_precision']:.3f} < 0.23 (baseline 0.256)"
    )
    assert fp["mean_fp_per_tone"] <= 7.0, (
        f"onset FALSE POSITIVES got worse: FP-set mean false onsets/tone "
        f"{fp['mean_fp_per_tone']:.2f} > 7.0 (baseline 6.46)"
    )


def test_fp_set_still_finds_real_note_starts(fp):
    """RECALL FLOOR on the FP set: the 1 real onset per sustained tone must always be
    found — an over-aggressive FP fix that eats it along with the false onsets fails."""
    min_recall = min(m["recall"] for m in fp["per"].values())
    assert min_recall >= 0.99, (
        f"an FP-set take lost a real note-start: min recall {min_recall:.3f} "
        f"< 0.99 (baseline 1.000)"
    )


def test_recall_set_keeps_real_rearticulations(rc):
    """RECALL FLOOR on the safety set: detached quarters, repeated same-pitch re-bows,
    and fast 60 ms notes must keep firing. This is the guard the trap warns about — a
    pitch-continuity/min-spacing gate would silently regress these."""
    assert rc["mean_recall"] >= 0.99, (
        f"onset RECALL regressed on real re-articulations: mean recall "
        f"{rc['mean_recall']:.3f} < 0.99 (baseline 0.995)"
    )
    assert rc["min_recall"] >= 0.95, (
        f"a re-articulation condition lost onsets: min recall {rc['min_recall']:.3f} "
        f"< 0.95 (baseline 0.969, very_fast_60ms)"
    )
    # Per-condition floors so a regression can't hide behind the mean.
    for name, m in rc["per"].items():
        floor = 0.95 if name == "very_fast_60ms" else 0.99
        assert m["recall"] >= floor, (
            f"recall regressed on {name}: {m['recall']:.3f} < {floor}"
        )


def test_recall_set_introduces_no_new_false_onsets(rc):
    """PRECISION FLOOR on the safety set: clean detached/repeated/fast lines currently
    fire exactly their true onsets (precision 1.0); a future change may not spray new
    false onsets across them."""
    assert rc["mean_precision"] >= 0.99, (
        f"new false onsets on clean re-articulations: mean precision "
        f"{rc['mean_precision']:.3f} < 0.99 (baseline 1.000)"
    )
