"""Cold-start diagnostic first-session — a 3-probe violin placement.

A brand-new student's model is blank (every skill unobserved), so early
recommendations are guesses. This is a short sequence of graded probes that
collectively seed the 6 audio-MEASURABLE skills in one sitting. The client renders
each probe with its existing scale / double-stop generators, grades it on-device,
and POSTs it as a normal session tagged ``metadata.diagnostic_probe = <id>``; the
usual ingest (extract_observations → BaselineUpdater) then seeds the skill estimates.
This module owns only the probe **spec**, completion tracking, and a provisional
level read — no new grading path.

Scope (chosen 2026-07-15): the **3-probe placement** measures skill QUALITY at a
fixed difficulty. A precise LEVEL ("you're ~grade 5") comes later from an *adaptive*
pass that escalates difficulty — which depends on the library difficulty grades
(``library/difficulty.py``) being calibrated first. ``provisional_level`` here is a
rough quality-based hint, not the authoritative level.

Only skills with a ``graded_take`` extractor are probed (see skills.py). Bow control
is measured, but by the open-string warm-up (its own ``bow_take`` modality), not a
probe here. Shifting, tone, vibrato, dynamics, articulation and sight-reading have no
audio extractor, so the diagnostic honestly does not claim to measure them.

The probe CONTENT (keys, tempos, which double stops, instructions) is deliberately
DATA so the violinist can tune the pedagogy without touching any caller. `kind` is
the client renderer to use; `focus` is a presentation hint (e.g. metronome on for the
rhythm probe); `reveals` is which skills the resulting take seeds.
"""
from __future__ import annotations

from .model import StudentModel

# Skills a graded take can actually observe (mirror of skills.py observable_via).
MEASURABLE: frozenset[str] = frozenset({
    "intonation", "note_accuracy", "rhythm", "tempo_stability",
    "double_stops", "note_steadiness",
})

# The ordered probe sequence. TUNE THIS (Developer A) — it is pedagogy, not logic.
# Three graded takes cover all six measurable skills: a slow scale reads pitch/note/
# steadiness, the same scale at tempo to a metronome reads timing (isolated by being
# a separate, faster take), and open double stops read dyad tuning.
DIAGNOSTIC_PROBES: list[dict] = [
    {
        "id": "scale_intonation",
        "title": "D major scale — slow & in tune",
        "instructions": "Play a one-octave D major scale, up and down, slowly (♩≈60) "
                        "and as in tune as you can. No metronome — focus on pitch.",
        "kind": "scale",
        "focus": "intonation",
        "params": {"family": "scales", "root": "D", "scale_type": "ionian",
                   "start_octave": 4, "octaves": 1, "direction": "updown",
                   "bpm": 60, "metronome": False},
        "reveals": ["intonation", "note_accuracy", "note_steadiness"],
    },
    {
        "id": "scale_rhythm",
        "title": "D major scale — locked to the beat",
        "instructions": "Play the same scale again, but this time lock every note to "
                        "the metronome at ♩=80. We're listening to your timing.",
        "kind": "scale",
        "focus": "rhythm",
        "params": {"family": "scales", "root": "D", "scale_type": "ionian",
                   "start_octave": 4, "octaves": 1, "direction": "updown",
                   "bpm": 80, "metronome": True},
        "reveals": ["rhythm", "tempo_stability"],
    },
    {
        "id": "double_stops",
        "title": "D major in double-stop thirds",
        "instructions": "Play a one-octave D major scale in double-stop thirds, slowly "
                        "and as in tune as you can. Take it note by note — this shows "
                        "how you tune two strings at once.",
        "kind": "double_stops",
        "focus": "double_stops",
        "params": {"family": "doubleStops", "root": "D", "scale_type": "ionian",
                   "interval": "thirds", "start_octave": 3, "octaves": 1,
                   "direction": "updown", "bpm": 60},
        "reveals": ["double_stops", "intonation"],
    },
]

# Provisional level thresholds on the mean measurable-skill quality (0-100). These are
# a rough hint only (quality != level); adaptive placement replaces them later.
_LEVEL_BANDS = ((45.0, "beginner"), (72.0, "intermediate"), (float("inf"), "advanced"))


def probes() -> list[dict]:
    return [dict(p) for p in DIAGNOSTIC_PROBES]


def probe_ids() -> list[str]:
    return [p["id"] for p in DIAGNOSTIC_PROBES]


def completed_probe_ids(sessions) -> set[str]:
    """Which probe ids have at least one graded session tagged for them."""
    want = set(probe_ids())
    done = set()
    for s in sessions:
        pid = (getattr(s, "metadata", None) or {}).get("diagnostic_probe")
        if pid in want:
            done.add(pid)
    return done


def is_complete(sessions) -> bool:
    return completed_probe_ids(sessions) == set(probe_ids())


def inferred_level(model: StudentModel) -> str:
    """A PROVISIONAL beginner/intermediate/advanced hint from the mean quality of the
    measurable skills that have been observed. "" until at least one is observed."""
    skills = getattr(getattr(model, "technical", None), "skills", {}) or {}
    levels = [est.level for sid, est in skills.items()
              if sid in MEASURABLE and est is not None and est.level is not None]
    if not levels:
        return ""
    mean = sum(levels) / len(levels)
    for hi, name in _LEVEL_BANDS:
        if mean < hi:
            return name
    return "advanced"
