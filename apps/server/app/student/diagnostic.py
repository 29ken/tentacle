"""Cold-start diagnostic first-session — the placement probe sequence.

A brand-new student's model is blank (every skill unobserved), so early
recommendations are guesses. This is a short sequence of graded probes that
collectively seed the audio-measurable skills in one sitting. The client renders
each probe with its existing exercise generators (or the bow warm-up), grades it
on-device, and POSTs it as a normal session tagged ``metadata.diagnostic_probe =
<id>``; the usual ingest (extract_observations → BaselineUpdater) then seeds the
skill estimates. This module owns only the probe **spec**, completion tracking,
and a provisional level read — no new grading path.

Scope (chosen 2026-07-15): the placement measures skill QUALITY at a fixed
difficulty. A precise LEVEL ("you're ~grade 5") comes later from an *adaptive*
pass that escalates difficulty — which depends on the library difficulty grades
(``library/difficulty.py``) being calibrated first. ``provisional_level`` here is
a rough quality-based hint, not the authoritative level.

Design (revised 2026-08-04): the original three probes were all one key, one
shape and one hand — a D major scale, the same scale to a click, and that scale
in thirds. Three structural problems followed, and this spec fixes all three:

  * **One probe, one faculty.** The probes now cover the left hand (scale), the
    timing sense (pulse), the right hand (long bows), then crossings, shifting
    and double stops. The right hand was previously unmeasured entirely even
    though its grader (``practice/bowScore.ts``) was already calibrated.
  * **``reveals`` is now ROUTING, not prose.** It used to be documentation that
    no code read, so every probe seeded whatever the generic ingest happened to
    seed — the "focus on pitch" probe still emitted rhythm and tempo_stability
    (and got penalised against a tempo the player was told to ignore), and the
    rhythm probe re-seeded intonation. ``extract_observations`` now filters a
    probe's observations down to the skills it declares (see ``reveals_for``).
    That, not a metronome flag, is what actually isolates the probes.
  * **Instrument-neutral content.** ``root`` and ``start_octave`` are
    deliberately ABSENT: the client already picks the player's instrument's own
    default root and register (ScalePractice reads ``useInstrument``), so
    omitting them puts a cellist in cello register instead of the hardcoded
    violin D major every instrument used to get.

Tiering: ``core`` probes run at onboarding — one per faculty, three takes, about
the same length as the old sequence but covering three faculties instead of one.
``extended`` probes are the ones a genuine beginner cannot execute at all
(crossings, shifts, double stops); probing those cold returns a floor score that
is noise rather than signal, so they are offered as a later sharpening pass and
gated by the client, not run at signup.

Sight reading remains unprobed. Its extractor already exists (baseline.py reads
``metadata.sight_read``) but there is no bank of graded never-seen excerpts to
draw from, and a probe whose content the student may already know measures
nothing. It stays declared-unobservable in skills.py until that content lands.

The probe CONTENT (keys, tempos, tempi, instructions) is deliberately DATA so the
violinist can tune the pedagogy without touching any caller. ``kind`` is the
client renderer to use; ``focus`` is a presentation hint; ``reveals`` is which
skills the resulting take seeds — and, since this revision, all it seeds.
"""
from __future__ import annotations

from .model import StudentModel

# Skills the probe sequence can actually observe. Beyond the six a generic graded
# take reads, the targeted drills make three more observable: the bow warm-up has
# its own on-device grader (bow_take), and the shifting / crossing drills are
# built so that the drill's own accuracy IS the skill (see baseline._DRILL_SKILLS).
MEASURABLE: frozenset[str] = frozenset({
    "intonation", "note_accuracy", "rhythm", "tempo_stability",
    "double_stops", "note_steadiness", "bow_control", "shifting",
    "string_crossing",
})

# The ordered probe sequence. TUNE THIS (Developer A) — it is pedagogy, not logic.
#
# NOTE the absent `root` / `start_octave` on every generated probe: that is the
# instrument-neutrality above, not an oversight. Adding them back re-pins every
# student to one instrument's register.
DIAGNOSTIC_PROBES: list[dict] = [
    # --- Core: one probe per faculty, run at onboarding -------------------
    {
        "id": "scale_intonation",
        "title": "A slow scale, one octave",
        "instructions": "Play one octave up and back down, slowly — about one note a "
                        "second. Take your time on every note. We are listening to how "
                        "in tune you are, not how fast you go.",
        "kind": "scale",
        "tier": "core",
        "focus": "intonation",
        "params": {"family": "scales", "scale_type": "ionian", "octaves": 1,
                   "direction": "updown", "bpm": 60},
        "reveals": ["intonation", "note_accuracy", "note_steadiness"],
    },
    {
        "id": "pulse_rhythm",
        "title": "Open strings on the beat",
        "instructions": "Swap between two open strings, one note on every click, one "
                        "bow per note. Do not use your left hand at all. This one is "
                        "only about landing each note right on the beat.",
        # Deliberately fingering-free: on the old sequence the rhythm probe was a
        # scale, so a student who could not find the third scored badly on RHYTHM.
        # Open strings a fifth apart keep the pitch changes (which the score-to-audio
        # aligner needs to find onsets) while removing the left hand entirely.
        "kind": "scale",
        "tier": "core",
        "focus": "rhythm",
        "params": {"family": "pulse", "scale_type": "ionian", "octaves": 1,
                   "direction": "up", "bpm": 80, "beats": 16},
        "reveals": ["rhythm", "tempo_stability"],
    },
    {
        "id": "bow_long_tones",
        "title": "Long bows on one string",
        "instructions": "Play one open string with long, slow bows — one whole bow for "
                        "every four clicks. Try to keep the sound the same the whole "
                        "way, from one end of the bow to the other. We are listening "
                        "to your bow, not your fingers.",
        # Routed to the open-string warm-up (practice/BowCheck.tsx), whose 4-strand
        # grader is calibrated against 14 labelled single-fault recordings. It was
        # already the best-validated detector in the app and the placement never
        # used it, so every student finished with the whole right hand unobserved.
        "kind": "bow",
        "tier": "core",
        "focus": "bow_control",
        "params": {"bpm": 60, "beats_per_bow": 4},
        "reveals": ["bow_control"],
    },
    # --- Extended: the sharpening pass, gated behind the core ------------
    {
        "id": "string_crossing",
        "title": "Crossing between two strings",
        "instructions": "Play an open string, then a note on the string above it, and "
                        "keep swapping — one note on every click. Let your bow do the "
                        "work. Try to keep the changes smooth and even.",
        "kind": "scale",
        "tier": "extended",
        "focus": "string_crossing",
        "params": {"family": "stringCrossing", "scale_type": "ionian", "octaves": 1,
                   "direction": "up", "bpm": 66},
        "reveals": ["string_crossing"],
    },
    {
        "id": "shifting",
        "title": "Slide up and come back",
        "instructions": "Start on the first note of the scale. Slide your hand up to "
                        "the next note, then come straight back to the first one. Do "
                        "that again for each note, going a little higher each time. "
                        "The note you come back to is the one we are checking — try to "
                        "land it in tune every time.",
        "kind": "scale",
        "tier": "extended",
        "focus": "shifting",
        "params": {"family": "shifting", "scale_type": "ionian", "octaves": 1,
                   "direction": "up", "bpm": 60, "shift_pattern": "shiftReturn"},
        "reveals": ["shifting"],
    },
    {
        "id": "double_stops",
        "title": "Two notes at once",
        "instructions": "Play a one-octave scale with two strings sounding together, "
                        "slowly and as in tune as you can. Take it one step at a time. "
                        "This shows how you tune two notes at the same time.",
        "kind": "double_stops",
        "tier": "extended",
        "focus": "double_stops",
        "params": {"family": "doubleStops", "scale_type": "ionian",
                   "interval": "thirds", "octaves": 1,
                   "direction": "updown", "bpm": 60},
        "reveals": ["double_stops"],
    },
]

# Provisional level thresholds on the mean measurable-skill quality (0-100). These are
# a rough hint only (quality != level); adaptive placement replaces them later.
_LEVEL_BANDS = ((45.0, "beginner"), (72.0, "intermediate"), (float("inf"), "advanced"))

_BY_ID: dict[str, dict] = {p["id"]: p for p in DIAGNOSTIC_PROBES}


def probes() -> list[dict]:
    return [dict(p) for p in DIAGNOSTIC_PROBES]


def probe_ids() -> list[str]:
    return [p["id"] for p in DIAGNOSTIC_PROBES]


def core_probe_ids() -> list[str]:
    """The onboarding subset — what "the skill check" means to a new student."""
    return [p["id"] for p in DIAGNOSTIC_PROBES if p.get("tier", "core") == "core"]


def reveals_for(probe_id) -> frozenset[str] | None:
    """Which skills a probe is allowed to seed — the ingest filter.

    None for anything that is not a known probe (i.e. ordinary practice, which is
    never filtered). This is what keeps the probes isolated from each other: the
    scale probe seeds pitch, the pulse probe seeds timing, and neither leaks into
    the other's estimate the way they did when `reveals` was only documentation.

    The tag is whatever a client put in ``metadata.diagnostic_probe``, which is a
    free-form dict on the session body — so it is not necessarily a string, and a
    list or dict there used to reach this lookup and raise "unhashable type" from
    inside ingest. A 500 on a value the model does not recognise is the wrong
    answer twice over: the request that carried it is an ordinary practice
    session, and the crash rolls back the engines' whole fold. Anything that is
    not a string is simply not a probe.
    """
    probe = _BY_ID.get(probe_id) if isinstance(probe_id, str) else None
    return frozenset(probe["reveals"]) if probe else None


def completed_probe_ids(sessions) -> set[str]:
    """Which probe ids have at least one graded session tagged for them.

    Non-string tags are skipped rather than tested: ``pid in want`` on a list or a
    dict raises the same "unhashable type" this read path would otherwise inherit
    from a session someone managed to store."""
    want = set(probe_ids())
    done = set()
    for s in sessions:
        pid = (getattr(s, "metadata", None) or {}).get("diagnostic_probe")
        if isinstance(pid, str) and pid in want:
            done.add(pid)
    return done


def is_complete(sessions) -> bool:
    """The CORE sequence is done — the student has a seeded model and onboarding
    can stop nudging. The extended probes are an optional sharpening pass, so
    holding the banner open until all six are played would nag every student who
    (correctly) skipped drills they can't yet execute."""
    return set(core_probe_ids()) <= completed_probe_ids(sessions)


def is_complete_all(sessions) -> bool:
    """Every probe, core and extended, has been played."""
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
