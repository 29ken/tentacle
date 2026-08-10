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
export function nextPokeMove(prev: number, roll: number = Math.random()): number {
  const n = POKE_MOVES.length;
  const clamp = (i: number, max: number) => Math.max(0, Math.min(i, max));
  if (prev < 0 || prev >= n) return clamp(Math.floor(roll * n), n - 1);
  // draw from the other four, then step over the one we just played
  const i = clamp(Math.floor(roll * (n - 1)), n - 2);
  return i >= prev ? i + 1 : i;
}
