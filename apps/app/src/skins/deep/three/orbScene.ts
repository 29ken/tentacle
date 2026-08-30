/**
 * THE APPROACH — the opener a ×5 earns, and the shot the run is built around.
 *
 * Six seconds, one unbroken camera move:
 *
 *   1 · Five orbs, each already lit in its own tier colour, come from BEHIND
 *       the lens and tear away down the tunnel toward a ring in the deep.
 *   2 · The camera falls in with them and ORBITS — a slow half-circle around
 *       the flight, four and a half seconds to get from behind them to ahead
 *       of them, easing off and picking up three times on the way.
 *   3 · It settles onto the axis at the front, facing back, arriving just
 *       before the first orb does.
 *   4 · They arrive one at a time, best LAST, each filling more of the frame
 *       than the one before, until the best hits the lens and its colour
 *       takes the screen. That flood is the cut into the reveals.
 *
 * WHY IT STOPPED FEELING RIGID. Three causes, and they are all the same one —
 * a curve reaching zero velocity somewhere it should not:
 *
 *   · The camera used to be a lerp to one station and then a lerp to another,
 *     each smoothstepped. Smoothstep begins AND ends at zero velocity, so the
 *     junction between them was a dead stop in mid-flight. The azimuth is now
 *     the sum of three OVERLAPPING eases: three accelerations, three settles,
 *     and an angular rate that dips between them without ever reaching zero.
 *   · Radius and height ride their own beats, offset from the azimuth's, so
 *     the camera accelerates in one axis while easing in another and the move
 *     never breathes in unison.
 *   · The orbs flew down five straight parallel lines. Nothing in water does
 *     that; it is the motion of a diagram. They spiral now — the formation
 *     turning as its radius closes — so every path is a banking curve.
 *
 * IT AIMS AT THE ORBS, NOT AT THE TUNNEL. The camera sits off the axis while
 * the pack is on it, so every orb is at a wider angle from the view than any
 * fixed aim point is, and the nearer the orb the wider. Aiming down the
 * tunnel pinned the whole flight against one edge of a portrait frame with
 * half the screen empty, and no value of the offset fixed it for every moment
 * of the move, because the geometry changes as the pack passes. Aiming at the
 * mean of whatever is actually in front of the lens is self-correcting.
 *
 * NOTHING HERE DECIDES ANYTHING. The ledger is written before a frame
 * renders, so the arrival order is a display order over facts that already
 * exist — it cannot touch odds or pity. The colours are on the orbs from the
 * first frame rather than resolved at the ring: telling the child the good
 * news on the way in is the opposite of suspense-farming, and it is the same
 * refusal the reveal makes when it commits its colour once and never changes.
 */
import * as THREE from "three";
import { createStage } from "./stage.ts";
import { glowTexture } from "./gateScene.ts";
import { Spring } from "./spring.ts";
import { decayTrauma, shakeAt } from "./trauma.ts";
import {
  AZIMUTH_BEATS,
  CAM_Z,
  HEIGHT_BEATS,
  ORBIT_R0,
  ORB_GAP,
  ORB_RADIUS,
  ORB_SPIN,
  ORB_Z0,
  RADIUS_BEATS,
  RING_Z,
  SETTLE_AT,
  SETTLE_DUR,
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

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
/** Smootherstep — zero first AND second derivative at both ends, so a beat
 *  has no jerk where it starts or settles, only where it means to. */
const smoother = (x: number): number => x * x * x * (x * (x * 6 - 15) + 10);
/** One eased beat of a move. */
const beat = (t: number, at: number, dur: number): number => smoother(clamp01((t - at) / dur));
/** Several of them, overlapping, summed — a move found in stages rather than
 *  executed in one. */
const beats = (t: number, list: readonly (readonly [number, number, number])[]): number => {
  let v = 0;
  for (const [at, dur, amount] of list) v += amount * beat(t, at, dur);
  return v;
};

export function createOrbs(host: HTMLElement, opts: OrbOpts): OrbHandle | null {
  const stage = createStage(host, { unlit: true, snow: false, fogDensity: 0.02, fov: 62, fps: 60, dpr: 3, post: true });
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

  /* the impact flash — a lens-filling additive disc, invisible until the
     instant the best orb reaches the camera, then a hard one-frame pulse.
     Sits ON the camera rather than in the tunnel, because a flash has to
     read as the LENS being hit, not an object appearing in the scene. */
  const flashMat = new THREE.SpriteMaterial({
    map: glow,
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });
  const flash = new THREE.Sprite(flashMat);
  flash.scale.setScalar(0.001);
  scene.add(flash);

  /* The tunnel it hangs in — and the thing the orbit moves AGAINST. Parallax
     is the only evidence a camera is travelling; swinging one around empty
     water is indistinguishable from standing still. It runs the whole length
     of the flight, because the camera ends up at the far end looking back. */
  const tubeMat = new THREE.MeshBasicMaterial({
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });
  const tubeGeo = new THREE.TorusGeometry(1, 0.014, 8, 140);
  for (let i = 0; i < 46; i++) {
    const m = new THREE.Mesh(tubeGeo, tubeMat);
    m.position.z = RING_Z + 16 - i * 2.8;
    m.scale.setScalar(2.6 + ((i * 0.618) % 1) * 1.8);
    m.rotation.x = (((i * 0.7548) % 1) - 0.5) * 0.34;
    m.rotation.y = (((i * 0.5698) % 1) - 0.5) * 0.28;
    scene.add(m);
  }

  /* the orbs: a white core inside a wide coloured halo, so each blooms its
     own tier without a post pass */
  interface Orb {
    g: THREE.Group;
    core: THREE.Sprite;
    halo: THREE.Sprite;
    /** Where it sits around the formation, in radians. */
    a: number;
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
    scene.add(g);
    return {
      g,
      core,
      halo,
      // spread around the formation so they read as five things, not a smear
      a: (i / Math.max(1, colors.length)) * Math.PI * 2,
      // spawn BEHIND the lens, staggered, best last
      z0: ORB_Z0 + i * ORB_GAP,
      last: i === colors.length - 1,
    };
  });

  const front = new THREE.Vector3(0, 0.1, CAM_Z);
  const pos = new THREE.Vector3();
  const orbit = new THREE.Vector3();
  const target = new THREE.Vector3();
  const aimed = new THREE.Vector3(0, 0, RING_Z);
  const packAim = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const rel = new THREE.Vector3();
  // THE CAMERA HAS WEIGHT. `pos` above stays the ideal path — the sum of
  // beats that gives the orbit its slow-then-quick, slow-then-quick shape —
  // and these three springs CHASE it rather than being read directly. A
  // spring chasing a moving target lags, and lags harder while the target is
  // still accelerating, which is exactly the overshoot-and-correct a real
  // operator's camera has and a value read straight off a curve never does.
  const camX = new Spring(0);
  const camY = new Spring(0);
  const camZ = new Spring(9);
  let settleKicked = false;
  let trauma = 0;
  let hitstop = 0;
  let hit = false;
  let flashOpacity = 1;

  let t = 0;
  let flared = -1;

  stage.start((_now, rawDt) => {
    const dt = hitstop > 0 ? rawDt * 0.04 : rawDt;
    if (hitstop > 0) hitstop = Math.max(0, hitstop - rawDt);
    trauma = decayTrauma(trauma, dt);
    t += dt;
    const flown = travelled(t);

    /* 1 · the orbs spiral down the tunnel. Position only — visibility needs
       the camera, and the camera needs to know where they are. */
    for (const o of orbs) {
      o.g.position.z = o.z0 - flown;
      // progress along ITS OWN flight, so the spiral resolves with the orb
      // however far the tunnel is retuned
      const k = clamp01(flown / (o.z0 - CAM_Z));
      const e = smoother(k);
      // the formation turns as it closes: part linear so it is always
      // rotating, part eased so it accelerates into the run-in
      const ang = o.a + ORB_SPIN * (0.35 * k + 0.65 * e);
      const r = ORB_RADIUS * (1 - e * 0.94);
      // a small organic wander on top of the spiral, each orb its own phase,
      // so five paths that share one formula still read as five INDIVIDUAL
      // flight paths rather than one rigid shape rotated five times
      const wob = 0.14 * (1 - e * 0.8);
      o.g.position.x = Math.cos(ang) * r + Math.sin(t * 1.7 + o.a * 3.1) * wob;
      o.g.position.y = Math.sin(ang) * r * 0.8 + Math.cos(t * 1.4 + o.a * 2.3) * wob * 0.7;
    }

    /* 2 · THE CAMERA ORBITS the pack — azimuth, radius and height each on
       their own overlapping beats, so it is always moving in something. */
    const lead = ORB_Z0 - flown;
    const centre = lead + 10; // the middle of the five
    const az = Math.PI * beats(t, AZIMUTH_BEATS);
    const rad = ORBIT_R0 + beats(t, RADIUS_BEATS);
    const high = 2 + beats(t, HEIGHT_BEATS);
    orbit.set(Math.sin(az) * rad, high, centre + Math.cos(az) * rad);
    // the last push: it leaves the orbit and settles onto the axis ahead of
    // them, arriving just before the first one lands
    const settle = beat(t, SETTLE_AT, SETTLE_DUR);
    pos.lerpVectors(orbit, front, settle);
    // ANTICIPATION. The instant the final rush begins, the spring gets a
    // shove AWAY from where it is about to be asked to go — a real operator
    // gathers themselves before a fast move, they do not simply accelerate
    // into it from a standing start.
    if (!settleKicked && t >= SETTLE_AT) {
      settleKicked = true;
      camZ.kick(9);
      camY.kick(-1.4);
    }
    const shake = shakeAt(trauma, t);
    camera.position.set(
      camX.update(pos.x, dt, 130, 15) + shake.x,
      camY.update(pos.y, dt, 130, 15) + shake.y,
      camZ.update(pos.z, dt, 110, 14),
    );

    /* 3 · it aims at whatever is in front of it — self-correcting framing */
    let n = 0;
    packAim.set(0, 0, 0);
    for (const o of orbs) {
      if (o.g.position.z > pos.z - 2) continue; // behind the lens
      packAim.add(o.g.position);
      n += 1;
    }
    if (n > 0) packAim.multiplyScalar(1 / n);
    else packAim.set(0, 0, centre);
    // once settled it holds the axis and waits for them to come to it
    target.set(0, 0, CAM_Z + 34).lerp(packAim, 1 - settle);
    // damped as well as eased, so the turn carries weight instead of snapping
    // to wherever the maths says this frame — but tight enough that the lag
    // does not itself become a framing error, since the aim point runs down
    // the tunnel at speed and a slack filter leaves it metres short
    aimed.lerp(target, 1 - Math.exp(-9 * dt));
    camera.lookAt(aimed);
    // a breath of roll. lookAt levels the horizon exactly, every frame, which
    // is the one thing no operator ever manages and the eye reads as a rig.
    camera.rotateZ(Math.sin(t * 0.42) * 0.035 * (1 - settle) + shake.roll);
    if (camera instanceof THREE.PerspectiveCamera) {
      // the lens breathes on its own beat, offset from all the others
      const fov = 62 + 9 * beat(t, 0.8, 1.4) - 7 * beat(t, 2.6, 1.6) + 10 * settle;
      if (Math.abs(camera.fov - fov) > 0.05) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
    }
    camera.getWorldDirection(fwd);

    /* 4 · what is drawn. Only what is IN FRONT of the lens — the same rule
       before and after the camera comes about, because it is asked of the
       view direction rather than of Z. An additive sprite behind the camera
       is a screen-wide white blowout and a lie about where the orb is. */
    for (const o of orbs) {
      rel.copy(o.g.position).sub(camera.position);
      const d = rel.dot(fwd);
      // the last stays lit right up to the lens: fading it out before it
      // lands is exactly the moment the shot is built to deliver
      const vis = o.last ? clamp01((d - 0.1) / 2.2) : clamp01((d - 1.2) / 3.5);
      o.core.material.opacity = vis;
      o.halo.material.opacity = vis * 0.95;
      if (o.last && d < 16) {
        const near = 1 - clamp01(d / 16);
        const swell = near * near * near;
        o.halo.scale.setScalar(2.4 + swell * 26);
        o.core.scale.setScalar(0.7 + swell * 11);
      }
      // THE IMPACT. Fires once, the instant the best orb reaches the lens —
      // the same plane the DOM's flood is timed against (orbTiming.ts's
      // HIT_LAST_MS solves for exactly this: when this orb's world Z reaches
      // the camera's parked Z), so the shake and the DOM colour take-over
      // land on the same frame without the two having to share state.
      if (o.last && !hit && d < 0.35) {
        hit = true;
        trauma = 1;
        hitstop = 0.1;
        flashMat.color.copy(best);
      }
    }

    // the flash: a hard pulse that decays fast, well inside the flood's own
    // 500ms fade — it is the impact FRAME, not the takeover itself
    if (hit) {
      flashOpacity = Math.max(0, flashOpacity - dt * 5.5);
      flash.scale.setScalar(6.5);
      flash.position.copy(camera.position).addScaledVector(fwd, 2);
      flashMat.opacity = flashOpacity;
    }

    /* 5 · the ring flares in the colour of whichever orb is threading it,
       then burns over to the best as the camera comes about to face it */
    for (let i = 0; i < orbs.length; i++) {
      if (i > flared && orbs[i].g.position.z <= RING_Z) {
        flared = i;
        ringMat.color.copy(colors[i]);
        ringMat.opacity = 1;
      }
    }
    ringMat.opacity = Math.max(0.5 + settle * 0.45, ringMat.opacity - dt * 0.9);
    if (settle > 0.02) ringMat.color.lerp(best, Math.min(1, dt * 2.6 * settle));
    ring.rotation.z += dt * 0.25;

    if (stage.post) {
      stage.post.aberration.value = 0.008 + trauma * 0.06;
      stage.post.gradeAmount.value = 0.15 + settle * 0.25 + trauma * 0.35;
      stage.post.grade.value.lerp(best, Math.min(1, dt * 3));
    }
  });

  return { dispose: () => stage.dispose() };
}
