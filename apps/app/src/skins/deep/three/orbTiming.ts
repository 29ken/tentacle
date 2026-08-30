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
export const ORB_A = 15.3;

/** How far an orb has travelled at time `t`, in world units. */
export const travelled = (t: number): number => ORB_A * Math.pow(Math.max(0, t), ORB_P);
/** Where the camera ends up: past the ring, past the flight, facing back.
 *  Deeper than it was, because the chase needed somewhere to happen — the
 *  camera now travels most of this distance with the orbs before overtaking
 *  them, and a short tunnel gave it nowhere to do that. */
export const CAM_Z = -64;
/** Spawn: behind the lens, staggered, so they arrive one at a time. */
export const ORB_Z0 = 16;
/** Wider than it was: acceleration bunches the arrivals, and five hits inside
 *  a third of a second is one smear rather than five events. */
export const ORB_GAP = 4.5;

/**
 * THE CAMERA IS ONE MOVE, NOT TWO.
 *
 * It used to be a lerp to a side station followed by a lerp to a far one,
 * each smoothstepped. Smoothstep ends at zero velocity and begins at zero
 * velocity, so the two segments met at a dead stop: the camera visibly halted
 * in mid-flight and set off again, which is the whole of why it read as
 * rigid. There is now a single eased parameter driving a single spline
 * through every waypoint, so velocity is continuous by construction and there
 * is no junction left to stop at.
 *
 * AND IT CHASES THE ORBS, NOT A FIXED PATH. Flying a set curve down the
 * tunnel meant the camera raced ahead of a flight that was itself
 * accelerating: by a third of the way in it was past every orb and the frame
 * was empty water. Its depth is now derived FROM the pack — it rides a fixed
 * distance behind the trailing orb, so it stays with them however the flight
 * is retuned — and only the slingshot at the end is on a clock.
 */
export const HOME_Z = 9;
/** How far BEHIND the trailing orb the camera rides while chasing. Closer
 *  than it was, so the pack fills more of the frame than the empty water
 *  around it. */
export const TRAIL = 20;
/**
 * How far off the axis it swings for three-quarter view.
 *
 * SMALL, and it has to be. The camera aims down the tunnel while sitting off
 * to one side, so every orb is at a WIDER angle from the view axis than the
 * aim point is — the nearer the orb, the wider. At eleven units off-axis the
 * trailing orb sat 12 degrees out in a frame with 18 degrees of horizontal
 * half-angle, which is what pinned the whole pack against the left edge with
 * half the screen empty. Six keeps the spread inside the frame.
 */
export const LAT_X = 5;
export const LAT_Y = 1.6;
/** How far ahead of the leading orb the camera looks while chasing. Far, for
 *  the same reason: a near aim point swings the view sideways. */
export const AIM_AHEAD = 20;

/** It sits still while they stream past it, then falls in behind them. */
export const CHASE_AT = 0.55;
export const CHASE_DUR = 1.5;
/** The slingshot: it closes, passes the whole flight and comes about. */
export const RUSH_AT = 2.45;
export const RUSH_DUR = 0.6;

/** When orb `i` reaches the camera, in seconds — the inverse of `travelled`. */
export const hitAt = (i: number): number =>
  Math.pow((ORB_Z0 + i * ORB_GAP - CAM_Z) / ORB_A, 1 / ORB_P);

/** When the last of five arrives — the moment its colour takes the frame. */
export const HIT_LAST_MS = Math.round(hitAt(4) * 1000);
