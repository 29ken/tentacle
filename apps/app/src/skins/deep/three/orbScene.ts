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
 * IT IS ONE MOVE. Position and aim each ride a Catmull-Rom spline driven by a
 * single smootherstep, so velocity is continuous everywhere and there is no
 * junction to stop at — the old version lerped to a side station and then to
 * a far one, each smoothstepping to a halt, and the dead beat between them
 * was the whole of why it read as rigid.
 *
 * IT OVERTAKES ITS OWN TARGET while ten units off the axis, so the frame in
 * which the view comes about is never near-degenerate; a lookAt whose target
 * and position coincide whips through a random orientation.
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
  AIM_AHEAD,
  CAM_Z,
  CHASE_AT,
  CHASE_DUR,
  HOME_Z,
  LAT_X,
  LAT_Y,
  ORB_GAP,
  ORB_Z0,
  RING_Z,
  RUSH_AT,
  RUSH_DUR,
  TRAIL,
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
/** Smootherstep — zero FIRST and SECOND derivative at both ends, so the move
 *  has no jerk where it starts or settles, only where it means to. */
const smoother = (x: number): number => x * x * x * (x * (x * 6 - 15) + 10);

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

  /* ---- the camera ----------------------------------------------------------
     Its DEPTH is derived from the pack rather than from a curve: it rides a
     fixed distance behind the trailing orb, so it stays with a flight that is
     itself accelerating. A fixed path could not — the first version raced
     ahead of them by a third of the way in and spent the middle of the shot
     pointing at empty water.

     Its lateral swing and the final slingshot are on their own envelopes, all
     smootherstep, and they OVERLAP rather than abut: the camera is always
     moving in something, so there is no beat where it stops. That dead beat
     between two smoothstepped segments was the whole of what read as rigid. */

  const pos = new THREE.Vector3();
  const target = new THREE.Vector3();
  const aimed = new THREE.Vector3(0, 0, RING_Z);
  const packAim = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const rel = new THREE.Vector3();

  let t = 0;
  let flared = -1;

  stage.start((_now, dt) => {
    t += dt;

    /* 1 · the orbs travel and converge. Position only — visibility needs the
       camera, and the camera needs to know where they are. */
    for (const o of orbs) {
      o.g.position.z = o.z0 - travelled(t);
      // progress along ITS OWN flight, so the convergence lands with the orb
      // however far the tunnel is retuned to
      const k = clamp01(travelled(t) / (o.z0 - CAM_Z));
      // They start spread in a ring so they read as five things, and close
      // onto the axis as they run in, so the last one arrives down the middle
      // of the lens rather than clipping past its corner.
      const spread = 1 - smoother(k) * 0.94;
      o.g.position.x = o.x * spread;
      o.g.position.y = o.y * spread;
    }

    /* 2 · THE CAMERA. Depth chases the pack; the swing and the slingshot ride
       overlapping envelopes, so it is never not moving. */
    const lead = ORB_Z0 - travelled(t);
    const chase = smoother(clamp01((t - CHASE_AT) / CHASE_DUR));
    const rush = smoother(clamp01((t - RUSH_AT) / RUSH_DUR));
    // wide while chasing, and STILL wide through the turn — it comes back to
    // the axis only as the slingshot finishes, which is what keeps the camera
    // and its own aim apart in X at the frame the view comes about. Let them
    // meet on the axis and the lookAt is degenerate and whips.
    const lat = smoother(clamp01((t - CHASE_AT) / (CHASE_DUR * 0.8))) * (1 - rush);
    const trailZ = lead + TRAIL;
    const camZ = (1 - rush) * (HOME_Z + (trailZ - HOME_Z) * chase) + rush * CAM_Z;
    pos.set(
      LAT_X * lat,
      // the float is damped out as it lines up: a breathing lens is life
      // early and a missed hit late
      0.1 + LAT_Y * lat + Math.sin(t * 0.7) * 0.16 * (1 - rush),
      camZ,
    );
    camera.position.copy(pos);

    /* 3 · WHERE IT LOOKS. At the orbs themselves — the mean of the ones in
       front of it — rather than at a point down the tunnel.
       A fixed aim cannot stay composed here: the camera sits off the axis
       while the pack is ON it, so every orb is at a wider angle from the view
       than the aim point is, and the nearer the orb the wider. Aiming down
       the tunnel therefore pinned the whole pack against one edge with half
       the frame empty, and no amount of tuning the offset fixed it for every
       moment of the move. Aiming at the subject is self-correcting. */
    let n = 0;
    packAim.set(0, 0, 0);
    for (const o of orbs) {
      if (o.g.position.z > camZ - 2) continue; // behind the lens
      packAim.add(o.g.position);
      n += 1;
    }
    if (n > 0) packAim.multiplyScalar(1 / n);
    else packAim.set(0, 0, lead - AIM_AHEAD);
    // and once it has passed them, back up the tunnel at what is coming
    target.set(0, 0, CAM_Z + 34).lerp(packAim, 1 - rush);
    // DAMPED as well as eased, so the turn carries a little weight instead of
    // snapping to wherever the maths says this frame
    aimed.lerp(target, 1 - Math.exp(-9 * dt));
    camera.lookAt(aimed);
    if (camera instanceof THREE.PerspectiveCamera) {
      // widest mid-chase, tightening as it settles onto the axis
      const fov = 62 + 13 * Math.sin(chase * Math.PI) + 8 * rush;
      if (Math.abs(camera.fov - fov) > 0.05) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
    }
    camera.getWorldDirection(fwd);

    /* 4 · what is drawn. Only what is IN FRONT of the lens — the same rule
       before and after the camera turns around, because it is asked of the
       view direction rather than of Z. An additive sprite behind the camera
       is a screen-wide white blowout and a lie about where the orb is. */
    for (const o of orbs) {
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
    // it brightens and burns over to the best colour across the back half of
    // the move — `u` is the camera's own progress, so the ring commits as the
    // view comes about to face it rather than on a clock of its own
    const late = rush;
    ringMat.opacity = Math.max(0.5 + late * 0.45, ringMat.opacity - dt * 0.9);
    if (late > 0.02) ringMat.color.lerp(best, Math.min(1, dt * 2.6 * late));
    ring.rotation.z += dt * 0.25;
  });

  return { dispose: () => stage.dispose() };
}
