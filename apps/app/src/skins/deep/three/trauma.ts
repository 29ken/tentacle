/**
 * Camera shake, Eiserloh's "trauma" model — a directional punch on the first
 * frame, handed off to a decaying oscillation.
 *
 * NOT PER-FRAME RANDOM. Literal jitter (a fresh random offset every frame)
 * reads as broken, not powerful — real impact shake is smooth, high-frequency
 * noise, not static. "Smooth" here is layered sine at incommensurate
 * frequencies rather than a Perlin library, in the same style the rest of
 * this scene already uses instead of Math.random (the plankton field, the
 * marine snow) — it is deterministic, costs nothing to evaluate, and never
 * repeats on any timescale this shot runs for.
 *
 * TRAUMA IS SQUARED. A linear falloff feels like it fades gently the whole
 * time; trauma^2 is sharp for the first instant and then falls away fast,
 * which is what an actual impact feels like — a shock, not a shiver.
 *
 * The caller owns `trauma` (add on impact, let it decay) and calls
 * `shakeAt(trauma, t)` each frame for an offset to add to camera position and
 * roll. Amplitudes are tuned small and the frequencies high on purpose: large
 * and slow reads as an earthquake, small and fast reads as a hit.
 */
export interface Shake {
  x: number;
  y: number;
  roll: number;
}

const n = (t: number, freq: number, phase: number): number =>
  Math.sin(t * freq + phase) * 0.6 + Math.sin(t * freq * 2.17 + phase * 1.31) * 0.4;

export function shakeAt(trauma: number, t: number): Shake {
  const k = trauma * trauma;
  return {
    x: k * 0.16 * n(t, 23, 0),
    y: k * 0.12 * n(t, 27, 1.7),
    roll: k * 0.028 * n(t, 19, 3.1),
  };
}

/** Exponential decay toward 0 — call once a frame with the current trauma. */
export function decayTrauma(trauma: number, dt: number, halfLifeS = 0.22): number {
  if (trauma <= 0.001) return 0;
  return trauma * Math.pow(0.5, dt / halfLifeS);
}
