/**
 * Inky's life arc — six "editions" of one vinyl-toy character, on the
 * lifetime-hours clock.
 *
 * Growth is ANNOUNCED. It used to happen silently between visits, which meant
 * the one thing the whole creature is for — practice made visible — was the
 * one thing nobody ever saw happen. Now the hours only ever earn a notch (see
 * GROWTH); being SHOWN it is a separate beat the player triggers by poking
 * him, and until they do he wears a cue and stays the size he was. The ledger
 * holds which notch he has actually been shown (deepState.grownTo).
 *
 * Scores never reach this file by design.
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
 * The growth ladder — the ONLY sizes he is ever drawn at.
 *
 * Growth used to be a stage base plus a continuous +8% "creep" across the
 * whole stage, and that creep was the problem: between 15h and 60h he gained
 * about a pixel a week. Nobody has ever noticed a pixel a week. So growth is
 * NOTCHED instead — a short list of sizes, and he is always standing on one of
 * them. Nothing in between, ever. Eight jumps across the whole arc, the
 * smallest of them +8%, most of them +14% or better: every one is a change you
 * can see from across the room, which is the only kind worth having.
 *
 * The stage floors are notches too, so an edition change and a growth step are
 * the same event rather than two that drift apart. The extra notches inside a
 * stage are what keep the long stretches (15h→60h) from going silent.
 *
 * The ceiling is set by the art, not by taste — the render sits on a canvas
 * with ~16% padding, so the figure is 84% of its box, and the honorific pill
 * sits directly under the hero: his arms reach it at ~1.11. 1.08 is the top.
 * Making him bigger than this needs a taller hero, not a bigger number.
 */
export const GROWTH: { hours: number; scale: number }[] = [
  { hours: 0, scale: 0.22 }, // inklet — a speck against the water
  { hours: 1, scale: 0.28 },
  { hours: 3, scale: 0.42 }, // settler
  { hours: 7, scale: 0.52 },
  { hours: 15, scale: 0.68 }, // juvenile
  { hours: 28, scale: 0.78 },
  { hours: 44, scale: 0.88 },
  { hours: 60, scale: 1.0 }, // grown — he owns the stage
  { hours: 200, scale: 1.08 }, // deep — the glow colourway, and a last nudge
];

/** The egg's size. Not on the ladder: it is not him yet, and it never grows. */
const EGG_SCALE = 0.4;

/**
 * Which notch his hours have EARNED (index into GROWTH), or -1 while he is
 * still an egg. What he is DRAWN at is a separate question — see the ledger's
 * `grownTo`: a notch he has earned but not yet been shown is growth that is
 * waiting for him to be poked (deepState / InkyHero).
 */
export function growthNotch(stats: HeroStats): number {
  if (inkyStage(stats) === "egg") return -1;
  const hours = stats.lifetimeMin / 60;
  let i = 0;
  for (let k = 0; k < GROWTH.length; k++) if (hours >= GROWTH[k].hours) i = k;
  return i;
}

/** The size at a notch. Out-of-range indices clamp, so a ledger written by a
 *  longer ladder (a future build, synced back) can never draw him at nothing. */
export function notchScale(notch: number): number {
  if (notch < 0) return EGG_SCALE;
  return GROWTH[Math.min(notch, GROWTH.length - 1)].scale;
}

/**
 * His full earned size, ignoring whether he has been shown it yet.
 *
 * This is the ceiling the reveal grows him TO, and the right size everywhere
 * the question "how big is he" is asked outside the home screen. Use
 * `notchScale(ledger.grownTo)` when what you want is how big he looks NOW.
 */
export function inkyScale(stats: HeroStats): number {
  return notchScale(growthNotch(stats));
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
