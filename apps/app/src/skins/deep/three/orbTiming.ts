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
/** World units a second, down the tunnel. */
export const ORB_SPEED = 26;
/** Where the camera ends up: past the ring, past the flight, facing back. */
export const CAM_Z = -50;
/** Spawn: behind the lens, staggered, so they arrive one at a time. */
export const ORB_Z0 = 16;
export const ORB_GAP = 3.2;

/** The camera's beats, in seconds. */
export const SWING_AT = 0.7;
export const SWING_DUR = 0.9;
export const AHEAD_AT = 1.6;
export const AHEAD_DUR = 0.8;

/** When orb `i` reaches the camera, in seconds. */
export const hitAt = (i: number): number => (ORB_Z0 + i * ORB_GAP - CAM_Z) / ORB_SPEED;

/** When the last of five arrives — the moment its colour takes the frame. */
export const HIT_LAST_MS = Math.round(hitAt(4) * 1000);
