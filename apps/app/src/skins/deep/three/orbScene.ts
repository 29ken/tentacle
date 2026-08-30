/**
 * THE APPROACH — the opener a ×5 earns, and the shot the run is built around.
 *
 * Four moves, one continuous camera:
 *
 *   1 · BEHIND THE LENS. Five orbs, one per draw, each already lit in its own
 *       tier colour, come from behind the camera and tear away from it down
 *       the tunnel toward a ring hanging in the deep.
 *   2 · PROFILE. The camera swings around to the side as they reach the ring,
 *       so the crossing reads as five lit beads threading one glowing hoop —
 *       a shape that is only legible from the side, which is why it goes
 *       there. The ring flares in the colour of whichever orb is passing.
 *   3 · AHEAD OF THEM. It keeps going: it arcs past the ring, overtakes the
 *       whole flight, and turns to face back up the tunnel. Now the ring is
 *       something you are looking AT, from the far side, with five orbs
 *       coming through it straight at you — and the ring burns over to the
 *       best of their colours while they close.
 *   4 · IMPACT. They arrive one at a time, best LAST, each filling more of
 *       the frame than the one before, until the best one hits the lens and
 *       its colour takes the screen. That flood is the cut into the reveals.
 *
 * THE CAMERA ARCS RATHER THAN CROSSING. Moving it straight down the axis
 * would carry it through its own look-at target, and a lookAt whose target
 * and position coincide is degenerate — the view whips through a random
 * orientation for a frame or two. Going around the outside keeps the two
 * separated in X the whole way, so the turn is smooth by construction rather
 * than by luck.
 *
 * NOTHING HERE DECIDES ANYTHING. The ledger is written before a frame
 * renders, so the crossing order is a display order over facts that already
 * exist — it cannot touch odds or pity. The colours are on the orbs from the
 * first frame rather than resolved at the ring: telling the child the good
 * news on the way in is the opposite of suspense-farming, and it is the same
 * refusal the reveal makes when it commits its colour once and never changes.
 */
import * as THREE from "three";
import { createStage } from "./stage.ts";
import { glowTexture } from "./gateScene.ts";
import {
  AHEAD_AT,
  AHEAD_DUR,
  CAM_Z,
  ORB_GAP,
  ORB_Z0,
  RING_Z,
  SWING_AT,
  SWING_DUR,
  travelled,
} from "./orbTiming.ts";

export interface OrbOpts {
  /** One colour per draw, in the order they should arrive. Best LAST. */
  colors: string[];
}

export interface OrbHandle {
  dispose(): void;
}

const NEUTRAL = new THREE.Color("#cfe3f5");

/* The choreography lives in orbTiming.ts, which imports nothing — the DOM
   needs the moment of impact to time its flood, and importing it from here
   would pull three.js into the main bundle. */

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const smooth = (x: number): number => x * x * (3 - 2 * x);

export function createOrbs(host: HTMLElement, opts: OrbOpts): OrbHandle | null {
  const stage = createStage(host, { unlit: true, snow: false, fogDensity: 0.024, fov: 62, fps: 60, dpr: 3 });
  if (!stage) return null;
  const { scene, camera } = stage;
  const glow = glowTexture();
  const colors = opts.colors.map((c) => new THREE.Color(c));
  const best = colors[colors.length - 1] ?? NEUTRAL;

  /* the ring they thread */
  const ringMat = new THREE.MeshBasicMaterial({
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const m = new THREE.Mesh(new THREE.TorusGeometry(2.4 + i * 0.5, 0.03, 10, 200), ringMat);
    m.position.z = -i * 0.5;
    ring.add(m);
  }
  ring.position.z = RING_Z;
  scene.add(ring);

  /* the tunnel it hangs in, so the ring has somewhere to BE. Without depth
     behind it the ring is a circle on a black card again. It runs both ways
     from the ring, because the camera ends up on the far side of it. */
  const tubeMat = new THREE.MeshBasicMaterial({
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });
  const tubeGeo = new THREE.TorusGeometry(1, 0.014, 8, 140);
  for (let i = 0; i < 30; i++) {
    const m = new THREE.Mesh(tubeGeo, tubeMat);
    m.position.z = RING_Z + 14 - i * 2.6;
    m.scale.setScalar(2.6 + ((i * 0.618) % 1) * 1.6);
    m.rotation.x = (((i * 0.7548) % 1) - 0.5) * 0.3;
    scene.add(m);
  }

  /* the orbs: a white core inside a wide coloured halo, so each blooms its
     own tier without a post pass */
  interface Orb {
    g: THREE.Group;
    core: THREE.Sprite;
    halo: THREE.Sprite;
    x: number;
    y: number;
    z0: number;
    last: boolean;
  }
  const orbs: Orb[] = colors.map((c, i) => {
    const g = new THREE.Group();
    const sprite = (color: THREE.ColorRepresentation, scale: number) => {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glow,
          color,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      s.scale.setScalar(scale);
      g.add(s);
      return s;
    };
    const halo = sprite(c, 2.4);
    const core = sprite(0xffffff, 0.7);
    // a ring formation, so they read as five distinct things and not one smear
    const a = (i / Math.max(1, colors.length)) * Math.PI * 2;
    const x = Math.cos(a) * 1.15;
    const y = Math.sin(a) * 0.85;
    const z0 = ORB_Z0 + i * ORB_GAP;
    g.position.set(x, y, z0);
    scene.add(g);
    return { g, core, halo, x, y, z0, last: i === colors.length - 1 };
  });

  /* the camera's three stations */
  const home = new THREE.Vector3(0, 0, 9);
  const side = new THREE.Vector3(15.5, 3.2, RING_Z + 5);
  // dead ON the axis: the orbs arrive down the barrel, and a camera parked
  // 0.8 above it made them pass low and out of the corner of frame instead
  const far = new THREE.Vector3(0, 0.1, CAM_Z);
  const lookNear = new THREE.Vector3(0, 0, RING_Z);
  const lookBack = new THREE.Vector3(0, 0, 6);

  const pos = new THREE.Vector3();
  const target = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const rel = new THREE.Vector3();

  let t = 0;
  let flared = -1;

  stage.start((_now, dt) => {
    t += dt;

    /* THE CAMERA. One continuous move through three stations: forward, then
       profile, then around and past everything to face back up the tunnel. */
    const s1 = smooth(clamp01((t - SWING_AT) / SWING_DUR));
    const s2 = smooth(clamp01((t - AHEAD_AT) / AHEAD_DUR));
    pos.lerpVectors(home, side, s1).lerp(far, s2);
    // the arc: it bulges outward through the turn instead of passing through
    // its own target, which is what keeps the lookAt well-conditioned
    pos.x += Math.sin(s2 * Math.PI) * 9;
    // the float is damped out as it lines up: a breathing lens is life early
    // and a missed hit late
    pos.y += Math.sin(t * 0.7) * 0.14 * (1 - s2);
    target.lerpVectors(lookNear, lookBack, s2);
    camera.position.copy(pos);
    camera.lookAt(target);
    if (camera instanceof THREE.PerspectiveCamera) {
      // a shove of field of view on the way past, and again on the run in
      const fov = 62 + 9 * Math.sin(clamp01(t / 0.8) * Math.PI) + 8 * s2;
      if (Math.abs(camera.fov - fov) > 0.05) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
    }
    camera.getWorldDirection(fwd);

    /* the orbs travel, converge, and are drawn only when they are IN FRONT of
       the lens — which is the same rule before and after the camera turns
       around, because it is asked of the view direction rather than of Z. An
       additive sprite behind the camera is a screen-wide white blowout and a
       lie about where the orb is. */
    for (const o of orbs) {
      // accelerating, and shared with the DOM so the flood cannot drift
      o.g.position.z = o.z0 - travelled(t);
      // They start spread in a ring so they read as five things, and close
      // onto the axis as they run in, so the last one arrives down the middle
      // of the lens rather than clipping past its corner.
      const k = clamp01((o.z0 - o.g.position.z) / 44);
      const spread = 1 - smooth(k) * 0.94;
      o.g.position.x = o.x * spread;
      o.g.position.y = o.y * spread;

      rel.copy(o.g.position).sub(camera.position);
      const d = rel.dot(fwd);
      // it stays lit right up to the lens: fading the last one out before it
      // lands is exactly the moment the shot is built to deliver
      const vis = o.last ? clamp01((d - 0.1) / 2.2) : clamp01((d - 1.2) / 3.5);
      o.core.material.opacity = vis;
      o.halo.material.opacity = vis * 0.95;
      // THE RUN IN. The last one swells as it closes, so it does not merely
      // arrive — it fills the frame and hits the lens.
      if (o.last && d < 16) {
        const near = 1 - clamp01(d / 16);
        const swell = near * near * near;
        o.halo.scale.setScalar(2.4 + swell * 26);
        o.core.scale.setScalar(0.7 + swell * 11);
      }
    }

    /* the ring flares in the colour of whichever orb is crossing it, then
       burns over to the best colour once the camera is looking back at it */
    for (let i = 0; i < orbs.length; i++) {
      if (i > flared && orbs[i].g.position.z <= RING_Z) {
        flared = i;
        ringMat.color.copy(colors[i]);
        ringMat.opacity = 1;
      }
    }
    ringMat.opacity = Math.max(0.5 + s2 * 0.4, ringMat.opacity - dt * 0.9);
    if (s2 > 0.05) ringMat.color.lerp(best, Math.min(1, dt * 2.4 * s2));
    ring.rotation.z += dt * 0.25;
  });

  return { dispose: () => stage.dispose() };
}
