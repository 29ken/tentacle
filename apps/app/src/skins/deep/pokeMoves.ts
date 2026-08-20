/**
 * The things Inky does when you poke him.
 *
 * One is drawn at random per poke. A pet that answers with the same canned
 * gesture every time reads as a button; five, shuffled, read as a creature —
 * which is why the draw here never repeats the move it just played. That is the
 * whole rule, and it is worth a test: a repeat is the one outcome that looks
 * like the poke didn't register.
 *
 * `ms` is the length of the matching `@keyframes inky-<id>` in deep.css. The
 * class starts the animation; this number only says how long the class stays
 * on, so the two have to agree — too short and he freezes mid-lap, too long and
 * he sits still at the end of one.
 */
export interface PokeMove {
  id: string;
  ms: number;
}

export const POKE_MOVES: PokeMove[] = [
  { id: "dart", ms: 1900 }, // off, around, and back to you
  { id: "circle", ms: 2400 }, // two laps of his own spot
  { id: "tumble", ms: 1500 }, // a forward somersault
  { id: "jet", ms: 1400 }, // a squid's jet: coil, shoot up, drift down
  { id: "wiggle", ms: 1100 }, // a shimmy where he stands
];

/**
 * Index of the move to play next, given the one just played (`-1` for none).
 * `roll` is injectable so the no-repeat rule can be tested.
 */
/**
 * The unprompted celebration for a graded run he just heard. NOT in the poke
 * pool: it is his answer to the child's PLAYING, and a gesture that can also
 * fall out of a random poke stops meaning that.
 */
export const CHEER_MOVE: PokeMove = { id: "cheer", ms: 2600 };

/**
 * The growth reveal. Also NOT in the poke pool, and for a stronger reason than
 * the cheer: it is the ONE gesture that changes him. He gathers, holds, and
 * comes out the other side bigger — so the poke that spends a waiting growth
 * has to be unmistakably not one of the five, or the change reads as a glitch.
 */
export const GROW_MOVE: PokeMove = { id: "grow", ms: 3000 };

export function nextPokeMove(prev: number, roll: number = Math.random()): number {
  const n = POKE_MOVES.length;
  const clamp = (i: number, max: number) => Math.max(0, Math.min(i, max));
  if (prev < 0 || prev >= n) return clamp(Math.floor(roll * n), n - 1);
  // draw from the other four, then step over the one we just played
  const i = clamp(Math.floor(roll * (n - 1)), n - 2);
  return i >= prev ? i + 1 : i;
}

/**
 * The notes a poke lets off.
 *
 * A poke does NOT replace the notes still in the air — it adds to them, so
 * spamming him fills the water instead of restarting one puff of five. Each set
 * therefore has to land somewhere of its own: identical sets stacked on the same
 * pixels read as one brighter set, which is the very thing we're trying not to
 * draw.
 */
export const NOTE_MS = 1900;

/** Sets kept at once. A cap only a spammer reaches; past it the oldest goes. */
export const MAX_NOTE_BURSTS = 12;

export interface NoteBurst {
  id: number;
  /** px sideways, so a second set doesn't sit on the first */
  x: number;
  /** a size of its own, so the stack has depth */
  scale: number;
}

/**
 * Where set `id` sits. Deterministic and spread by odd steps: consecutive pokes
 * land far apart, and the pattern only comes back around after a dozen of them.
 */
export function noteBurst(id: number): NoteBurst {
  return {
    id,
    x: (((id * 5) % 9) - 4) * 9,
    scale: 0.82 + ((id * 3) % 5) * 0.09,
  };
}

/** Add a set, dropping the oldest once the water is full. */
export function pushBurst(bursts: NoteBurst[], id: number): NoteBurst[] {
  return [...bursts, noteBurst(id)].slice(-MAX_NOTE_BURSTS);
}
