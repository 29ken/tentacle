"""The technical-skill taxonomy.

Each skill is a first-class object (not a bare string or score) so it can carry
metadata now and typed pedagogy relations later. ``related`` is deliberately a
*seed* for a future typed graph (prerequisite-of / component-of /
shared-mechanism); today it is untyped and unused by the baseline engines —
do not build reasoning on it yet.

The registry is open: future code (or server config) can register new skills
without touching callers, which only ever iterate ``all_skills()`` or look up
by id. Skill ids are stable API — they appear in stored JSON and client code,
so renaming one is a data migration, not an edit.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class SkillDef:
    id: str
    name: str
    category: str          # "left_hand" | "right_hand" | "timing" | "expression"
    description: str
    # Seed relations for the future skill graph (untyped for now — see module doc).
    related: tuple[str, ...] = field(default=())
    # Which senses can actually measure this skill — the model's honesty about
    # its own blind spots. "graded_take" = score-referenced audio analysis;
    # "audio" = reference-free passive listening; "vision" = camera (future);
    # "teacher" = human assessment (lesson notes). A skill whose modalities
    # aren't connected yet is *stated* as unknown, not silently omitted.
    observable_via: tuple[str, ...] = field(default=("graded_take",))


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


def _seed() -> None:
    for s in [
        SkillDef("intonation", "Intonation", "left_hand",
                 "Playing in tune — pitch accuracy against the score's targets.",
                 observable_via=("graded_take", "audio")),
        SkillDef("rhythm", "Rhythm", "timing",
                 "Placing notes at the right time — onset accuracy against the beat.",
                 related=("tempo_stability",)),
        SkillDef("tempo_stability", "Tempo stability", "timing",
                 "Holding a steady pulse across a passage without drifting."),
        SkillDef("shifting", "Shifting", "left_hand",
                 "Moving cleanly and accurately between positions.",
                 related=("intonation",),
                 observable_via=("vision", "teacher")),
        SkillDef("double_stops", "Double stops", "left_hand",
                 "Tuning and balancing two simultaneous pitches.",
                 related=("intonation", "shifting")),
        SkillDef("bow_control", "Bow control", "right_hand",
                 "Straight, controlled bowing — contact point, speed and pressure.",
                 related=("tone",),
                 observable_via=("vision", "teacher")),
        SkillDef("string_crossing", "String crossing", "right_hand",
                 "Clean level changes between strings without extra noise.",
                 related=("bow_control",),
                 observable_via=("vision", "teacher")),
        SkillDef("articulation", "Articulation", "right_hand",
                 "Realising the score's attack markings — staccato, legato, accents.",
                 related=("bow_control",),
                 observable_via=("graded_take", "teacher")),
        SkillDef("tone", "Tone", "expression",
                 "Steady, resonant sound quality within sustained notes.",
                 observable_via=("graded_take", "teacher")),
        SkillDef("vibrato", "Vibrato", "expression",
                 "Controlled oscillation on sustained notes — rate, width, coverage.",
                 related=("tone",),
                 observable_via=("graded_take", "audio")),
        SkillDef("dynamics", "Dynamics", "expression",
                 "Shaping loudness — range and contrast across a piece.",
                 observable_via=("graded_take", "teacher")),
        SkillDef("sight_reading", "Sight reading", "musicianship",
                 "Playing unfamiliar notation accurately on a first pass."),
    ]:
        register_skill(s)


_seed()
