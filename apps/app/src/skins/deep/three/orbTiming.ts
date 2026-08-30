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
 * Retune the camera or the orb speed and the flood retimes itself.
 */

/** Where the ring hangs. */
export const RING_Z = -15;
/**
 * THE FLIGHT ACCELERATES. Distance travelled is A·t^P rather than S·t, so the
 * orbs drift out of the lens, gather, and are hauling by the time they come
 * back at it — constant velocity is the one thing that never reads as fast,
 * because there is nothing to compare the speed against.
 *
 * A power law is chosen over an eased curve for one reason: it INVERTS in
 * closed form, so the exact instant each orb reaches the lens is still a
 * formula rather than a search, and the DOM's flood can be timed off it.
 */
export const ORB_P = 1.45;
export const ORB_A = 16.29;

/** How far an orb has travelled at time `t`, in world units. */
export const travelled = (t: number): number => ORB_A * Math.pow(Math.max(0, t), ORB_P);
/** Where the camera ends up: past the ring, past the flight, facing back. */
export const CAM_Z = -50;
/** Spawn: behind the lens, staggered, so they arrive one at a time. */
export const ORB_Z0 = 16;
/** Wider than it was: acceleration bunches the arrivals, and five hits inside
 *  a third of a second is one smear rather than five events. */
export const ORB_GAP = 4.5;

/** The camera's beats, in seconds. It is in place, turned around and settled
 *  before the first orb arrives — see hitAt(0) below. */
export const SWING_AT = 0.75;
export const SWING_DUR = 0.95;
export const AHEAD_AT = 1.7;
export const AHEAD_DUR = 0.85;

/** When orb `i` reaches the camera, in seconds — the inverse of `travelled`. */
export const hitAt = (i: number): number =>
  Math.pow((ORB_Z0 + i * ORB_GAP - CAM_Z) / ORB_A, 1 / ORB_P);

/** When the last of five arrives — the moment its colour takes the frame. */
export const HIT_LAST_MS = Math.round(hitAt(4) * 1000);
