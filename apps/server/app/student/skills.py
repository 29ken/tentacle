"""The technical-skill taxonomy.

Each skill is a first-class object (not a bare string or score) so it can carry
metadata and typed pedagogy relations. Relations are a **typed graph**: each
``SkillEdge`` on skill X names another skill Y and how Y relates to X —

  * ``prerequisite_of`` — Y must be solid before X can improve (the strongest
    causal signal: weak Y is a prime suspect when X is weak);
  * ``component_of``     — Y is one ingredient X is built from;
  * ``shared_mechanism`` — Y and X draw on the same underlying control, so they
    tend to move together (weakest causal signal).

These are **pedagogy priors, not learned facts** — centuries of violin teaching,
not this student's data. The diagnosis engine traverses them (relation-weighted)
to rank suspected causes; a future engine may learn edge *strengths*, but only
once both endpoints become directly observable.

The registry is open: future code (or server config) can register new skills
without touching callers, which only ever iterate ``all_skills()`` or look up
by id. Skill ids are stable API — they appear in stored JSON and client code,
so renaming one is a data migration, not an edit.
"""

from __future__ import annotations

from dataclasses import dataclass, field

# Relation weights: how strongly a weak neighbour implicates itself as the cause
# of a weak skill. Prerequisites dominate; shared mechanisms barely nudge.
RELATION_WEIGHT: dict[str, float] = {
    "prerequisite_of": 1.0,
    "component_of": 0.7,
    "shared_mechanism": 0.4,
}


@dataclass(frozen=True)
class SkillEdge:
    """An edge FROM the owning skill X TO skill ``to`` (=Y), read "Y ``relation``
    X" — e.g. SkillEdge("intonation", "prerequisite_of") on `shifting` means
    intonation is a prerequisite of shifting."""

    to: str
    relation: str  # see RELATION_WEIGHT


@dataclass(frozen=True)
class SkillDef:
    id: str
    name: str
    category: str          # "left_hand" | "right_hand" | "timing" | "expression"
    description: str
    # Typed pedagogy edges to skills that underlie this one (see module doc).
    edges: tuple[SkillEdge, ...] = field(default=())
    # Which senses can actually measure this skill — the model's honesty about
    # its own blind spots. "graded_take" = score-referenced audio analysis;
    # "bow_take" = the on-device open-string bow-control warm-up (no score, but a
    # known target — a straight, even tone); "audio" = reference-free passive
    # listening; "vision" = camera (future); "teacher" = human assessment (lesson
    # notes). A skill whose modalities aren't connected yet is *stated* as unknown,
    # not silently omitted.
    observable_via: tuple[str, ...] = field(default=("graded_take",))

    @property
    def related(self) -> tuple[str, ...]:
        """The neighbour ids only — backward-compatible view for callers that
        just want the adjacency (e.g. the skills API), not the relation types."""
        return tuple(e.to for e in self.edges)


_SKILLS: dict[str, SkillDef] = {}


def register_skill(skill: SkillDef) -> SkillDef:
    """Add a skill to the registry (idempotent for identical redefinitions)."""
    existing = _SKILLS.get(skill.id)
    if existing is not None and existing != skill:
        raise ValueError(f"skill id already registered with different def: {skill.id}")
    _SKILLS[skill.id] = skill
    return skill


def get_skill(skill_id: str) -> SkillDef | None:
    return _SKILLS.get(skill_id)


def all_skills() -> list[SkillDef]:
    return list(_SKILLS.values())


def _pre(*ids: str) -> tuple[SkillEdge, ...]:
    return tuple(SkillEdge(i, "prerequisite_of") for i in ids)


def _seed() -> None:
    for s in [
        SkillDef("note_accuracy", "Note accuracy", "left_hand",
                 "Playing the written notes — right pitches, nothing missed or wrong. "
                 "The coarse layer beneath intonation (which grades how in-tune the "
                 "right notes are).",
                 edges=(SkillEdge("intonation", "prerequisite_of"),
                        SkillEdge("sight_reading", "component_of")),
                 observable_via=("graded_take", "audio")),
        SkillDef("intonation", "Intonation", "left_hand",
                 "Playing in tune — pitch accuracy against the score's targets.",
                 observable_via=("graded_take", "audio")),
        SkillDef("rhythm", "Rhythm", "timing",
                 "Placing notes at the right time — onset accuracy against the beat.",
                 edges=(SkillEdge("tempo_stability", "shared_mechanism"),)),
        SkillDef("tempo_stability", "Tempo stability", "timing",
                 "Holding a steady pulse across a passage without drifting."),
        SkillDef("shifting", "Shifting", "left_hand",
                 "Moving cleanly and accurately between positions.",
                 edges=_pre("intonation"),
                 # A generic take can't say which note was a shift, but the
                 # shift-and-return DRILL can: every second note is the landing
                 # after a shift, so the drill's own accuracy is the skill. Seeded
                 # from the placement's shifting probe only (baseline._DRILL_SKILLS).
                 observable_via=("graded_take", "vision", "teacher")),
        SkillDef("double_stops", "Double stops", "left_hand",
                 "Tuning and balancing two simultaneous pitches.",
                 edges=_pre("intonation", "shifting")),
        SkillDef("bow_control", "Bow control", "right_hand",
                 "Straight, controlled bowing — contact point, speed and pressure.",
                 observable_via=("bow_take", "teacher")),
        SkillDef("string_crossing", "String crossing", "right_hand",
                 "Clean level changes between strings without extra noise.",
                 edges=_pre("bow_control"),
                 # Same drill argument as `shifting`: in a bariolage every note is
                 # a crossing, so a fumbled one shows up as the missed or late note
                 # it caused. Seeded from the placement's crossing probe only.
                 observable_via=("graded_take", "vision", "teacher")),
        SkillDef("articulation", "Articulation", "right_hand",
                 "Realising the score's attack markings — staccato, legato, accents.",
                 edges=_pre("bow_control"),
                 observable_via=("teacher",)),  # no audio extractor yet — don't promise graded takes
        SkillDef("note_steadiness", "Note steadiness", "expression",
                 "Holding a steady pitch centre within a sustained note — no wobble.",
                 edges=(SkillEdge("intonation", "shared_mechanism"),),
                 observable_via=("graded_take", "audio")),
        SkillDef("tone", "Tone quality", "expression",
                 "Resonance, core and freedom from surface noise. Needs a teacher's "
                 "ear — no spectral audio measure yet, so never scored from a take.",
                 edges=(SkillEdge("bow_control", "component_of"),),
                 observable_via=("teacher",)),
        SkillDef("vibrato", "Vibrato", "expression",
                 "Controlled vibrato — rate, width, evenness. Not scorable from pieces "
                 "(the score doesn't mark where vibrato belongs, and styles legitimately "
                 "differ), so it needs a controlled long-tone lab or a teacher's ear. "
                 "Takes still report rate/width/coverage descriptively, unscored.",
                 edges=_pre("note_steadiness"),
                 observable_via=("teacher",)),  # + "lab" once the vibrato lab ships
        SkillDef("dynamics", "Dynamics", "expression",
                 "Shaping loudness to the score's markings. Needs those markings as a "
                 "reference and a calibrated mic (phone gain flattens loudness) — a "
                 "teacher's ear for now.",
                 observable_via=("teacher",)),
        SkillDef("sight_reading", "Sight reading", "musicianship",
                 "Playing unfamiliar notation accurately on a first pass.",
                 edges=(SkillEdge("rhythm", "component_of"),
                        SkillEdge("intonation", "component_of")),
                 # No client path flags a genuine first read yet, so nothing
                 # observes this — state it honestly rather than promising a take.
                 observable_via=()),
    ]:
        register_skill(s)


_seed()
