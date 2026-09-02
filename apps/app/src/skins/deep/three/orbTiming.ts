/**
 * The approach's choreography - HAND-AUTHORED KEYFRAMES, not a sum of
 * procedural functions. See keyframe.ts for why: a spring or a sine wave is
 * the right tool for something reacting to input nobody can predict; this
 * sequence is fixed and fully known six seconds ahead of time, which is
 * exactly the case animators sit down with a graph editor for instead.
 *
 * THIS MODULE STAYS FREE OF ANY IMPORT (including three.js and keyframe.ts).
 * The DOM has to know one number the scene decides - the instant the last
 * orb reaches the lens, which is when the colour flood starts - and pulling
 * that from a module that imports three.js would drag 520 kB of engine into
 * the main bundle. The plain numbers live here; orbScene.ts builds the
 * keyframe Tracks from them.
 */

/** Where the ring hangs. */
export const RING_Z = -15;

/**
 * THE FLIGHT ACCELERATES. Distance travelled is A*t^P rather than a flat
 * speed - the orbs drift out of the lens, gather, and are hauling by the
 * time they return to it. A power law rather than an eased curve for one
 * reason: it inverts in closed form, so the exact instant each orb reaches
 * the lens is a formula, not a guess that drifts the moment either side is
 * retuned.
 */
export const ORB_P = 1.35;
export const ORB_A = 7.885;

/** How far an orb has travelled at time `t`, in world units. */
export const travelled = (t: number): number => ORB_A * Math.pow(Math.max(0, t), ORB_P);

/** The formation spirals rather than flying five straight parallel lines -
 *  nothing in water moves in parallel rails, and a straight path is the one
 *  shape hand animation never produces without meaning to. */
export const ORB_SPIN = 2.0;
export const ORB_RADIUS = 1.5;

/**
 * MUCH SHORTER THAN THE ORBIT THIS REPLACED. The old camera swung a full
 * half-circle at a 30-unit radius, which meant it spent seconds viewing a
 * long wireframe tunnel EDGE-ON - evenly-spaced rings seen broadside project
 * as a repeating picket-fence of thin ellipses, which reads as a technical
 * wireframe render, not cinema, however well the timing is shaped. Every
 * position key below stays within about six units of the lens axis, so that
 * view never happens: the camera peeks, it does not orbit.
 */
export const CAM_Z = -46;
export const ORB_Z0 = 14;
export const ORB_GAP = 4.2;
export const HOME_Z = 9;

/**
 * THE CAMERA'S OWN KEYS. Position, in world units, at each authored moment.
 * Eight keys for six seconds - sparse on purpose. Two are literal holds
 * (`hold: true`): the value is FROZEN across the segment that follows, a
 * true zero-derivative stop, the thing a spring only ever approaches. Two
 * more are in-transit control points that shape the one big move (the
 * slingshot) as a single committed arc rather than a sum of oscillators.
 *
 *   0.00-0.35s  HOME, holding. The orbs launch past a camera that is not
 *               yet doing anything - one thing happening at a time.
 *   0.35-1.55s  drifts to a modest side-on chase position - six units off
 *               axis at most, so the tunnel is still seen at an oblique
 *               angle, never broadside.
 *   1.55-2.05s  HOLDS at the chase position. The frame is allowed to just
 *               sit there and be looked at.
 *   2.05-4.55s  the slingshot: one committed move, arcing past the ring and
 *               back onto the axis, with a hand-placed overshoot past the
 *               final resting spot rather than a spring computing one.
 *   4.55-end    settles and HOLDS on axis for the arrivals and the impact.
 */
export const CAM_POS: { t: number; x: number; y: number; z: number; hold?: boolean }[] = [
  { t: 0.0, x: 0, y: 0.05, z: HOME_Z, hold: true },
  { t: 0.35, x: 0, y: 0.05, z: HOME_Z },
  { t: 1.55, x: 5.4, y: 1.5, z: -7.5 },
  { t: 2.05, x: 5.4, y: 1.5, z: -7.5, hold: true },
  { t: 3.5, x: 2.2, y: 0.55, z: -29 },
  { t: 4.35, x: -0.35, y: 0.05, z: -48.5 },
  { t: 4.75, x: 0, y: 0.08, z: CAM_Z, hold: true },
];

/**
 * THE LOOK-AT BLEND. Not a position track - a 0..1 WEIGHT between "hold a
 * fixed point down the axis" (0) and "track the pack's own centroid" (1),
 * so the pack's live, computed position can still be followed without the
 * follow itself being a continuous formula: the WHEN of following is
 * authored, the WHERE is data.
 */
export const AIM_BLEND: { t: number; v: number; hold?: boolean }[] = [
  { t: 0.0, v: 0, hold: true },
  { t: 0.4, v: 0 },
  { t: 1.6, v: 1 },
  { t: 2.1, v: 1, hold: true },
  { t: 3.6, v: 1 },
  { t: 4.55, v: 0.12 },
  { t: 4.9, v: 0, hold: true },
];

/** THE LENS. Two deliberate moves - a widen into the chase, a punch-in
 *  toward the impact - each a hold either side, never a continuous breath. */
export const FOV: { t: number; v: number; hold?: boolean }[] = [
  { t: 0.0, v: 60, hold: true },
  { t: 0.4, v: 60 },
  { t: 1.6, v: 65 },
  { t: 2.1, v: 65, hold: true },
  { t: 3.5, v: 69 },
  { t: 4.4, v: 55 },
  { t: 4.75, v: 58, hold: true },
];

/** A single bank into the slingshot - the one place roll happens - rather
 *  than a permanent breathing tilt. */
export const ROLL: { t: number; v: number; hold?: boolean }[] = [
  { t: 0.0, v: 0, hold: true },
  { t: 2.05, v: 0 },
  { t: 3.0, v: 0.05 },
  { t: 4.35, v: -0.02 },
  { t: 4.75, v: 0, hold: true },
];

/** When orb `i` reaches the camera's resting Z, in seconds - the inverse of
 *  `travelled`. */
export const hitAt = (i: number): number => Math.pow((ORB_Z0 + i * ORB_GAP - CAM_Z) / ORB_A, 1 / ORB_P);

/** When the last of five arrives - the moment its colour takes the frame. */
export const HIT_LAST_MS = Math.round(hitAt(4) * 1000);
