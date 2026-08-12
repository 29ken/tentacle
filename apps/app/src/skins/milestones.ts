/**
 * Milestones — the skins' collection system, shared across the four identities.
 *
 * Two axes, mirroring how Opal's gems are earned:
 *  - "hours":  lifetime practice time (studio totals — every practicing minute
 *              the studio clock ever banked).
 *  - "streak": the BEST streak ever reached (high-water mark), so an earned
 *              milestone stays earned when a streak later breaks — a collection
 *              that can un-earn itself would punish, and this system rewards.
 *
 * Thresholds are shared; each identity names the same ladder in its own world
 * (a venue, a varnish coat, a depth, a sky). Locked milestones render WITH
 * their progress fraction — anticipation is part of the design.
 */
import type { SkinId } from "./index.ts";

export interface HeroStats {
  /** Current streak in days (respects the Settings testing override). */
  streak: number;
  /** High-water streak (never decreases — collection earns rest on this). */
  bestStreak: number;
  /** Lifetime practice minutes (studio totals). */
  lifetimeMin: number;
  todayMin: number;
  weekMin: number;
  /** Graded takes on record (display cache — used for ambient detail only). */
  runCount: number;
  level: number;
}

export type MilestoneAxis = "hours" | "streak";

export interface Milestone {
  id: string;
  axis: MilestoneAxis;
  /** Hours of lifetime practice, or days of best streak. */
  threshold: number;
  /** The same rung, named in each identity's world. */
  names: Record<SkinId, string>;
}

/** Lifetime-hours ladder (9 rungs). */
export const HOUR_MILESTONES: Milestone[] = [
  {
    id: "h1",
    axis: "hours",
    threshold: 1,
    names: { deep: "First Dive", hall: "First Bow", atelier: "Spruce Blank", nocturne: "First Star" },
  },
  {
    id: "h5",
    axis: "hours",
    threshold: 5,
    names: { deep: "Sunlit Zone", hall: "Practice Room", atelier: "First Coat", nocturne: "Waxing Crescent" },
  },
  {
    id: "h10",
    axis: "hours",
    threshold: 10,
    names: { deep: "Kelp Forest", hall: "Parlor Recital", atelier: "Second Coat", nocturne: "First Quarter" },
  },
  {
    id: "h25",
    axis: "hours",
    threshold: 25,
    names: { deep: "Twilight Zone", hall: "Chamber Hall", atelier: "Amber Glow", nocturne: "Gibbous Sky" },
  },
  {
    id: "h50",
    axis: "hours",
    threshold: 50,
    names: { deep: "Midnight Zone", hall: "Recital Hall", atelier: "Deep Varnish", nocturne: "Full Moon" },
  },
  {
    id: "h100",
    axis: "hours",
    threshold: 100,
    names: { deep: "Abyssal Plain", hall: "Grand Theatre", atelier: "Hand-Rubbed", nocturne: "Meteor Shower" },
  },
  {
    id: "h250",
    axis: "hours",
    threshold: 250,
    names: { deep: "Hadal Deep", hall: "Opera House", atelier: "Antiqued", nocturne: "Aurora" },
  },
  {
    id: "h500",
    axis: "hours",
    threshold: 500,
    names: { deep: "The Trench", hall: "Philharmonic", atelier: "Master's Finish", nocturne: "Galaxy" },
  },
  {
    id: "h1000",
    axis: "hours",
    threshold: 1000,
    names: {
      deep: "Pearl of the Deep",
      hall: "The Great Stage",
      atelier: "Golden Period",
      nocturne: "The Firmament",
    },
  },
];

/** Best-streak ladder (7 rungs). */
export const STREAK_MILESTONES: Milestone[] = [
  {
    id: "s3",
    axis: "streak",
    threshold: 3,
    names: { deep: "First Glow", hall: "Opening Night", atelier: "Steady Hands", nocturne: "Evening Star" },
  },
  {
    id: "s7",
    axis: "streak",
    threshold: 7,
    names: { deep: "Plankton Bloom", hall: "Full Week", atelier: "True Edge", nocturne: "Line of Three" },
  },
  {
    id: "s14",
    axis: "streak",
    threshold: 14,
    names: { deep: "Jellyfish Drift", hall: "The Residency", atelier: "Seasoned Wood", nocturne: "Constellation" },
  },
  {
    id: "s30",
    axis: "streak",
    threshold: 30,
    names: { deep: "Lantern School", hall: "Season Regular", atelier: "Perfect Joint", nocturne: "Star Chart" },
  },
  {
    id: "s60",
    axis: "streak",
    threshold: 60,
    names: { deep: "Glowing Reef", hall: "Standing Ovation", atelier: "Luthier's Eye", nocturne: "Zodiac" },
  },
  {
    id: "s100",
    axis: "streak",
    threshold: 100,
    names: { deep: "Bioluminal", hall: "The Hundredth Show", atelier: "Master Craftsman", nocturne: "Milky Way" },
  },
  {
    id: "s200",
    axis: "streak",
    threshold: 200,
    names: { deep: "The Beacon", hall: "The Legend", atelier: "The Tradition", nocturne: "The North Star" },
  },
];

export const MILESTONES: Milestone[] = [...HOUR_MILESTONES, ...STREAK_MILESTONES];

/** The stat a milestone measures, in its own unit (hours or days). */
export function milestoneValue(m: Milestone, stats: HeroStats): number {
  return m.axis === "hours" ? stats.lifetimeMin / 60 : stats.bestStreak;
}

export function isEarned(m: Milestone, stats: HeroStats): boolean {
  return milestoneValue(m, stats) >= m.threshold;
}

/** Progress toward a milestone, clamped to [0, 1]. */
export function milestoneFrac(m: Milestone, stats: HeroStats): number {
  const f = milestoneValue(m, stats) / m.threshold;
  return Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : 0;
}

/**
 * Hero tier — how many hours rungs are earned (0..9). The hero renderers scale
 * their object with this: a tier-0 pearl is a fleck; the tier-9 pearl fills
 * the stage.
 */
export function heroTier(stats: HeroStats): number {
  return HOUR_MILESTONES.filter((m) => isEarned(m, stats)).length;
}

/** Light tier — how many streak rungs are earned (0..7). The hours ladder says
 *  how deep the world is; this one says how much light you carry into it. */
export function lightTier(stats: HeroStats): number {
  return STREAK_MILESTONES.filter((m) => isEarned(m, stats)).length;
}

/**
 * The two ladders as 0..1 dials the scene can read.
 *
 * Hours darken and cool the water (you are descending); streak lights it back
 * up (you brought your own glow). Two different behaviours — how much you
 * play, and how steadily — so they get two different axes instead of both
 * being a number going up.
 */
export function depthLevel(stats: HeroStats): number {
  return heroTier(stats) / HOUR_MILESTONES.length;
}

export function lightLevel(stats: HeroStats): number {
  return lightTier(stats) / STREAK_MILESTONES.length;
}

/** The name of the highest earned hours rung in this identity's world —
 *  the honorific under the hero ("Twilight Zone", "Recital Hall"…). */
export function heroRankName(skin: SkinId, stats: HeroStats): string {
  const tier = heroTier(stats);
  if (tier === 0) return HOUR_MILESTONES[0].names[skin];
  return HOUR_MILESTONES[tier - 1].names[skin];
}

/** The nearest unearned milestone on either axis (highest progress first) —
 *  what the home's "next" card renders, fraction and all. */
export function nextMilestone(stats: HeroStats): Milestone | null {
  const locked = MILESTONES.filter((m) => !isEarned(m, stats));
  if (locked.length === 0) return null;
  return locked.reduce((a, b) => (milestoneFrac(b, stats) > milestoneFrac(a, stats) ? b : a));
}

/** Compact "4h 07m" / "45m" duration for the stat row. */
export function fmtMin(min: number): string {
  const whole = Math.max(0, Math.floor(min));
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  if (h <= 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

/** Whole hours for the all-time stat ("137h"; under an hour shows minutes). */
export function fmtHours(min: number): string {
  const h = Math.floor(min / 60);
  return h > 0 ? `${h}h` : `${Math.max(0, Math.floor(min))}m`;
}
