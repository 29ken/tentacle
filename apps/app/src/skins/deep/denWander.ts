/**
 * Where Inky swims to next in the den.
 *
 * He used to be pinned beside the shell you are closest to opening, which read
 * as a marker rather than a creature. Now he roams the whole shelf — a slow
 * glide to a random spot, a rest, then another — in the same screen fractions
 * everything else in the den is placed in (see denLayout).
 *
 * Two rules keep the randomness from looking like a glitch:
 *
 *   · a hop must actually travel (`MIN_TRAVEL`), or he twitches in place
 *   · a spot must clear the treasures, or he parks inside a concretion
 *
 * The nudge survives the roaming: roughly one stop in three is HOME — beside
 * the nearest locked shell — so he still spends his time near the thing you are
 * closest to opening without standing there like a pin.
 *
 * Rolls are injected so all of this is testable; the caller passes Math.random.
 */
/** His CENTRE, in the den's screen fractions — the same anchor a treasure has. */
export interface Spot {
  nx: number;
  ny: number;
}

/** Where he may swim: inside the stage, off the edges, clear of the hint line.
 *  These are the SCENE's limits; his own size narrows them further below. */
export const WANDER_BOUNDS = { minX: 0.13, maxX: 0.87, minY: 0.24, maxY: 0.86 };

/**
 * Fallback height in vh, for the one render before the home screen has ever
 * published its own. Normally the den copies `--inky-home-vh` — the hero's
 * MEASURED box — because the hero is elastic and a hat shrinks it, neither of
 * which a constant can follow.
 */
export const DEN_INKY_VH = 30;

/** How much of his square canvas is actually ink, measured off the render. */
const INK_W = 0.896;
const INK_H = 0.842;

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * The scene's limits, pulled in by however big he currently is.
 *
 * At cameo size this changes nothing. At home size he is a quarter of an iPad
 * wide, and the flat 0.13 edge left a quarter of him off the screen — so the
 * margin has to come from his own width, not a constant. If he is so large
 * that no band survives (a phone, at the top of the ladder), he simply holds
 * the centre rather than being clamped to a sliver.
 */
export function boundsFor(inkyPx: number, stageW: number, stageH: number): Bounds {
  if (!(inkyPx > 0) || !(stageW > 0) || !(stageH > 0)) return WANDER_BOUNDS;
  const halfX = (inkyPx * INK_W) / 2 / stageW;
  const halfY = (inkyPx * INK_H) / 2 / stageH;
  const minX = Math.max(WANDER_BOUNDS.minX, halfX);
  const maxX = Math.min(WANDER_BOUNDS.maxX, 1 - halfX);
  const minY = Math.max(WANDER_BOUNDS.minY, halfY);
  const maxY = Math.min(WANDER_BOUNDS.maxY, 1 - halfY);
  return {
    minX: minX <= maxX ? minX : 0.5,
    maxX: minX <= maxX ? maxX : 0.5,
    minY: minY <= maxY ? minY : 0.5,
    maxY: minY <= maxY ? maxY : 0.5,
  };
}

/** How close he may pass a treasure before he is sitting on it. Wider than it
 *  is tall: a fraction of the stage's WIDTH is more pixels than the same
 *  fraction of its height on every phone. */
const CLEAR_X = 0.115;
const CLEAR_Y = 0.09;

/** A shorter hop than this is a twitch, not a swim. */
const MIN_TRAVEL = 0.16;

/** Odds a stop is beside the nearest locked shell rather than open water. */
const HOME_ODDS = 1 / 3;

/** How far off the shell he may sit when he does come home. */
const HOME_JITTER = 0.06;

/** Candidate spots drawn before he settles for the roomiest one seen. */
const TRIES = 16;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

/** 1 = exactly at the clearance ellipse, >1 = clear, <1 = overlapping. */
function clearance(spot: Spot, items: Spot[]): number {
  let worst = Infinity;
  for (const it of items) {
    const dx = (spot.nx - it.nx) / CLEAR_X;
    const dy = (spot.ny - it.ny) / CLEAR_Y;
    worst = Math.min(worst, Math.hypot(dx, dy));
  }
  return worst;
}

function draw(home: Spot | null, roll: () => number, b: Bounds): Spot {
  const pick = roll();
  const rx = roll();
  const ry = roll();
  if (home && pick < HOME_ODDS) {
    return {
      nx: clamp(home.nx + (rx - 0.5) * 2 * HOME_JITTER, b.minX, b.maxX),
      ny: clamp(home.ny + (ry - 0.5) * 2 * HOME_JITTER, b.minY, b.maxY),
    };
  }
  return { nx: b.minX + rx * (b.maxX - b.minX), ny: b.minY + ry * (b.maxY - b.minY) };
}

/**
 * The next spot to swim to, given where he is, what is in the way, and the
 * shell he is meant to hover near (`null` once the den is complete).
 *
 * A clean spot wins outright; if the shelf is crowded enough that none of the
 * draws is clean, the roomiest one that still travelled wins — he keeps moving
 * rather than freezing while a sampler holds out for perfection.
 */
export function nextDenSpot(
  from: Spot,
  items: Spot[],
  home: Spot | null,
  roll: () => number = Math.random,
  bounds: Bounds = WANDER_BOUNDS,
): Spot {
  let best = from;
  let bestScore = -Infinity;
  for (let i = 0; i < TRIES; i++) {
    const spot = draw(home, roll, bounds);
    const travel = Math.hypot(spot.nx - from.nx, spot.ny - from.ny);
    const clear = clearance(spot, items);
    if (travel >= MIN_TRAVEL && clear >= 1) return spot;
    const score = Math.min(clear, 1) + Math.min(travel / MIN_TRAVEL, 1);
    if (score > bestScore) {
      bestScore = score;
      best = spot;
    }
  }
  return best;
}

/** How long the glide takes — a long crossing takes longer than a short one. */
export function swimMs(from: Spot, to: Spot): number {
  const d = Math.hypot(to.nx - from.nx, to.ny - from.ny);
  return Math.round(clamp(700 + d * 4200, 900, 3400));
}

/** How long he hangs there before the next one. */
export function restMs(roll: () => number = Math.random): number {
  return Math.round(1600 + roll() * 3400);
}
