/**
 * The approach's choreography, as numbers — and NOTHING ELSE.
 *
 * This module exists because the DOM has to know one thing the 3D scene
 * decides: the instant the last orb reaches the lens, which is when the flood
 * starts. Importing that from orbScene.ts would be a static import of a module
 * that imports three.js, which drags 520 kB of engine into the main bundle and
 * undoes the lazy chunking the whole reveal depends on.
 *
 * So the geometry lives here, free of any import, and both sides read it.
 * Retune the flight and the flood retimes itself.
 */

/** Where the ring hangs. */
export const RING_Z = -15;

/**
 * THE FLIGHT ACCELERATES. Distance travelled is A*t^P rather than S*t, so the
 * orbs drift out of the lens, gather, and are hauling by the time they come
 * back at it — constant velocity is the one thing that never reads as fast,
 * because there is nothing to compare the speed against.
 *
 * A power law rather than an eased curve for one specific reason: it INVERTS
 * in closed form, so the exact instant each orb reaches the lens is still a
 * formula, and the DOM's flood is timed off the scene's own geometry rather
 * than a hand-typed guess that drifts the moment either side is retuned.
 */
export const ORB_P = 1.35;
export const ORB_A = 12.62;

/** How far an orb has travelled at time `t`, in world units. */
export const travelled = (t: number): number => ORB_A * Math.pow(Math.max(0, t), ORB_P);

/**
 * THE ORBS DO NOT FLY STRAIGHT. Five lights running down five parallel lines
 * is the motion of a diagram, and nothing in water does it. Each spirals
 * around the axis as it goes — the whole formation turning while its radius
 * closes — so every path is a curve that banks rather than a rail.
 *
 * SPIN is how far the formation rotates across the flight, in radians.
 */
export const ORB_SPIN = 2.4;
/** How wide the formation starts, before it closes onto the lens axis. */
export const ORB_RADIUS = 1.6;

/** Where the camera ends up: past the ring, past the flight, facing back. */
export const CAM_Z = -90;
/** Spawn: behind the lens, staggered, so they arrive one at a time. */
export const ORB_Z0 = 16;
export const ORB_GAP = 5;
/** Where the camera starts, and where the orbs first pass it. */
export const HOME_Z = 9;

/**
 * THE CAMERA ORBITS. It does not cut to the front, and it does not take a
 * straight line to get there: it swings a half-circle around the flight over
 * four and a half seconds and arrives ahead of them, facing back.
 *
 * The azimuth is the SUM OF THREE OVERLAPPING EASES rather than one. A single
 * ease accelerates once and decelerates once, which is the motion of a
 * mechanism; an operator finds a move in stages, easing off and picking it up
 * again. Three beats give three accelerations and three settles, and because
 * they OVERLAP the angular rate dips between them without ever reaching zero
 * — a slow-down, never a stop. A stop between two eased segments is precisely
 * what read as rigid before.
 *
 * Each entry is [start, duration, share of the half-turn].
 */
export const AZIMUTH_BEATS: readonly (readonly [number, number, number])[] = [
  [0.7, 1.6, 0.22],
  [1.9, 1.6, 0.34],
  [3.1, 1.5, 0.44],
];

/** Orbit radius and height, each on their own beats, so the arc is a curve in
 *  three dimensions rather than a flat turntable — and so the camera is
 *  changing speed in one axis while it eases in another, which is what stops
 *  the whole move from breathing in unison. */
export const ORBIT_R0 = 30;
export const RADIUS_BEATS: readonly (readonly [number, number, number])[] = [
  [1.2, 1.5, -8],
  [3.0, 1.6, 6],
];
export const HEIGHT_BEATS: readonly (readonly [number, number, number])[] = [
  [1.0, 1.8, 5],
  [3.2, 1.6, -6.5],
];

/** The last push: it leaves the orbit and settles onto the axis at the front,
 *  arriving just before the first orb does. */
export const SETTLE_AT = 3.9;
export const SETTLE_DUR = 0.85;

/** When orb `i` reaches the camera, in seconds — the inverse of `travelled`. */
export const hitAt = (i: number): number =>
  Math.pow((ORB_Z0 + i * ORB_GAP - CAM_Z) / ORB_A, 1 / ORB_P);

/** When the last of five arrives — the moment its colour takes the frame. */
export const HIT_LAST_MS = Math.round(hitAt(4) * 1000);
