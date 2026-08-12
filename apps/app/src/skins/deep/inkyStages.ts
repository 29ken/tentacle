/**
 * Inky's life arc — six "editions" of one vinyl-toy character, on the
 * lifetime-hours clock. Growth is witnessed, never announced: stage changes
 * happen silently between visits (the hatch is the one exception — see
 * deepState/Ceremony). Scores never reach this file by design.
 */
import type { HeroStats } from "../milestones.ts";

export type InkyStage = "egg" | "inklet" | "settler" | "juvenile" | "grown" | "deep";

/** Lifetime-hours floor for each stage, in order. "deep" is not bigger — it's
 *  the glow-in-the-dark colorway (bioluminescent freckles) that 200h earns. */
export const STAGES: { id: InkyStage; hours: number }[] = [
  { id: "egg", hours: 0 },
  { id: "inklet", hours: 0 }, // any practice at all hatches the egg
  { id: "settler", hours: 3 },
  { id: "juvenile", hours: 15 },
  { id: "grown", hours: 60 },
  { id: "deep", hours: 200 },
];

export function inkyStage(stats: HeroStats): InkyStage {
  if (stats.lifetimeMin <= 0 && stats.runCount === 0) return "egg";
  const hours = stats.lifetimeMin / 60;
  let stage: InkyStage = "inklet";
  for (const s of STAGES) {
    if (s.id === "egg") continue;
    if (hours >= s.hours) stage = s.id;
  }
  return stage;
}

/**
 * Body scale per stage (the vinyl figure "editions").
 *
 * The spread is the whole point: a hatchling should read as a speck against
 * the water and a grown Inky should own the stage. An earlier set ran 0.42 →
 * 1.0, which is only 2.4x end to end and left the first hour looking much like
 * the hundredth. The ceiling is set by the art, not taste — the render sits on
 * a canvas with ~16% padding, so the figure is 84% of its box and it fills the
 * hero area at about scale 1.19. The real ceiling is lower still and is not
 * the hero at all: the honorific pill sits directly beneath it, and his arms
 * reach it at ~1.11. So the top is pinned where it is and the range was won
 * at the SMALL end, which costs nothing — 0.22 → 1.08 is 4.9x end to end.
 * Making him bigger than this needs a taller hero, not a bigger number.
 */
const STAGE_SCALE: Record<InkyStage, number> = {
  egg: 0.4,
  inklet: 0.22,
  settler: 0.42,
  juvenile: 0.68,
  grown: 1,
  deep: 1,
};

/** How far a stage grows before the next edition takes over. */
const CREEP = 0.08;

/**
 * Continuous growth inside a stage: up to +8% before the next threshold, so a
 * week of practice visibly nudges him even between editions.
 *
 * Growth is one-way. "deep" is deliberately not BIGGER than grown — it is the
 * glow-in-the-dark colourway — but it must not be smaller either: reading its
 * flat base straight off the table used to hand back 1.0 to a player who had
 * already crept to 1.08, so passing 200 hours visibly shrank him. It holds the
 * top of the previous edition instead.
 */
export function inkyScale(stats: HeroStats): number {
  const stage = inkyStage(stats);
  const base = STAGE_SCALE[stage];
  if (stage === "egg") return base;
  if (stage === "deep") return Math.max(base, STAGE_SCALE.grown * (1 + CREEP));
  const hours = stats.lifetimeMin / 60;
  const idx = STAGES.findIndex((s) => s.id === stage);
  const floor = STAGES[idx].hours;
  const ceil = STAGES[idx + 1]?.hours ?? floor + 1;
  const frac = Math.min(1, Math.max(0, (hours - floor) / (ceil - floor)));
  return base * (1 + CREEP * frac);
}

/** Bioluminescent freckles — the streak made visible (capped; deterministic
 *  golden-angle spots on the dome so a new day adds one without reshuffling). */
export function freckleCount(stats: HeroStats): number {
  return Math.min(stats.streak, 14);
}

/** Glow charge from today's practice: 0 (dim, waking) → 1 (fully lit). */
export function glowCharge(stats: HeroStats): number {
  return Math.min(1, stats.todayMin / 30);
}

/** True while the player is lapsed — Inky sleeps (never sad, never sick). */
export function isResting(stats: HeroStats): boolean {
  return stats.streak === 0 && stats.todayMin <= 0 && stats.lifetimeMin > 0;
}
