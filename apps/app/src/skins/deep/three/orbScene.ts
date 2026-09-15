/**
 * THE APPROACH — the opener a ×5 earns, and the shot the run is built around.
 *
 * REBUILT AROUND HAND-AUTHORED KEYFRAMES (keyframe.ts, orbTiming.ts) rather
 * than a sum of procedural functions — springs, sine wobbles, an orbit
 * formula. The previous version was every one of those layered at once, and
 * two independent findings converged on the same diagnosis:
 *
 *   · Video, watched frame by frame for the first time (a contact sheet, not
 *     spaced screenshots — spaced stills cannot show a camera fighting
 *     itself) showed the true failure: for most of the shot the camera swung
 *     wide around a long tunnel of evenly-spaced rings, viewing them EDGE ON.
 *     A picket-fence of thin identical ellipses is what a wireframe render
 *     looks like, not what cinema looks like, however well the timing lands.
 *   · Research into how professional camera curves are actually authored
 *     (Unity's Keyframe struct, Unreal Sequencer's per-key tangents,
 *     Kochanek-Bartels' tension/continuity/bias) confirmed the deeper cause:
 *     a spring-damper is the right tool for something reacting to input
 *     nobody can predict, and the wrong tool for six seconds that are fully
 *     known in advance — which is exactly when an animator places a handful
 *     of keys instead. A spring driving x/y/z together is TWINNING, the
 *     animators' own word for the tell; a sine wave layered under it that
 *     never reaches zero is why nothing ever reads as a true hold; and
 *     several near-frequency oscillators summed together produce a slow
 *     pulsing hum nobody designed, the same beat-frequency interference two
 *     mistuned strings make.
 *
 * So: the camera's position, its look-at blend and its FOV are each their
 * own sparse Track (5-7 keys, real holds, hand-placed overshoot), and the
 * camera never swings more than about six units off the lens axis — it
 * peeks at the flight from an oblique angle, it does not orbit around it.
 * The tunnel is shorter and far sparser for the same reason peaks would
 * still show a picket fence if dense enough; the orbs are drawn larger
 * throughout, not just at the final swell, so the frame has a legible
 * subject in it at every beat instead of five pinpricks in dead black.
 *
 * NOTHING HERE DECIDES ANYTHING. The ledger is written before a frame
 * renders, so the arrival order is a display order over facts that already
 * exist — it cannot touch odds or pity. The colours are on the orbs from the
 * first frame rather than resolved at the ring: telling the child the good
 * news on the way in is the opposite of suspense-farming.
 */
import * as THREE from "three";
import { createStage } from "./stage.ts";
import { glowTexture, ringTexture } from "./gateScene.ts";
import { decayTrauma, shakeAt } from "./trauma.ts";
import { Track, Vec3Track } from "./keyframe.ts";
import {
  AIM_BLEND,
  CAM_POS,
  CAM_Z,
  FOV,
  ORB_GAP,
  ORB_RADIUS,
  ORB_SPIN,
  ORB_Z0,
  RING_Z,
  ROLL,
  travelled,
} from "./orbTiming.ts";

export interface OrbOpts {
  /** One colour per draw, in the order they should arrive. Best LAST. */
  colors: string[];
  /** The context was lost mid-approach — see StageOpts.onLost. */
  onLost?: () => void;
}

export interface OrbHandle {
  dispose(): void;
}

const NEUTRAL = new THREE.Color("#cfe3f5");
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

export function createOrbs(host: HTMLElement, opts: OrbOpts): OrbHandle | null {
  const stage = createStage(host, {
    unlit: true,
    snow: false,
    fogDensity: 0.03,
    fov: 60,
    fps: 60,
    dpr: 3,
    post: true,
    onLost: opts.onLost,
  });
  if (!stage) return null;
  const { scene, camera } = stage;
  const glow = glowTexture();
  // shared with gateScene: irregular studs and shimmer around the
  // circumference, so the ring reads as a magic circle rather than a hoop
  const rings = ringTexture();
  const colors = opts.colors.map((c) => new THREE.Color(c));
  const best = colors[colors.length - 1] ?? NEUTRAL;

  /* the ring they thread */
  const ringMat = new THREE.MeshBasicMaterial({
    map: rings,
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
    m.rotation.z = ((i * 0.4142135624) % 1) * Math.PI * 2; // phase-shifts the shared texture per ring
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

  /* THE TUNNEL. Far shorter and far sparser than before — CAM_Z is -46, not
     -90, so it does not need to run nearly as far; and even seen at the
     camera's widest six-unit lateral peek, a dozen well-spaced rings with
     real radius variance read as depth rather than a picket-fence. Density
     was never what sold the tunnel; the camera never being broadside to it
     is what does. */
  const tubeMat = new THREE.MeshBasicMaterial({
    map: rings,
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0.15,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });
  const tubeGeo = new THREE.TorusGeometry(1, 0.016, 8, 120);
  const TUNNEL_N = 15;
  for (let i = 0; i < TUNNEL_N; i++) {
    const m = new THREE.Mesh(tubeGeo, tubeMat);
    m.position.z = RING_Z + 14 - i * ((RING_Z + 14 - (CAM_Z - 8)) / TUNNEL_N);
    m.scale.setScalar(2.4 + ((i * 0.618) % 1) * 2.2);
    m.rotation.x = (((i * 0.7548) % 1) - 0.5) * 0.3;
    m.rotation.y = (((i * 0.5698) % 1) - 0.5) * 0.26;
    m.rotation.z = ((i * 0.4142135624) % 1) * Math.PI * 2;
    scene.add(m);
  }

  /* the orbs: a white core inside a wide coloured halo, drawn LARGER
     throughout than before — the contact sheet showed five pinpricks lost
     in dead black for most of the shot, which reads as debris, not as five
     lit things approaching. */
  interface Orb {
    g: THREE.Group;
    core: THREE.Sprite;
    halo: THREE.Sprite;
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
    const halo = sprite(c, 3.4);
    const core = sprite(0xffffff, 1.1);
    scene.add(g);
    return {
      g,
      core,
      halo,
      a: (i / Math.max(1, colors.length)) * Math.PI * 2,
      z0: ORB_Z0 + i * ORB_GAP,
      last: i === colors.length - 1,
    };
  });

  /* THE CAMERA'S OWN TRACKS. Position, look-at blend, FOV and roll each read
     independently — none of them share key times with any other, which is
     what stops them twinning into one indistinguishable modulation. */
  const posTrack = new Vec3Track(CAM_POS);
  const aimTrack = new Track(AIM_BLEND);
  const fovTrack = new Track(FOV);
  const rollTrack = new Track(ROLL);
  const END_T = CAM_POS[CAM_POS.length - 1].t;

  const pos = { x: 0, y: 0, z: 9 };
  const fixedAim = new THREE.Vector3(0, 0, RING_Z);
  const packAim = new THREE.Vector3();
  const aimed = new THREE.Vector3(0, 0, RING_Z);
  const fwd = new THREE.Vector3();
  const rel = new THREE.Vector3();

  let t = 0;
  let flared = -1;
  let trauma = 0;
  let hitstop = 0;
  let hit = false;
  let flashOpacity = 1;

  stage.start((_now, rawDt) => {
    const dt = hitstop > 0 ? rawDt * 0.04 : rawDt;
    if (hitstop > 0) hitstop = Math.max(0, hitstop - rawDt);
    trauma = decayTrauma(trauma, dt);
    t += dt;
    const flown = travelled(t);

    /* 1 · the orbs spiral down the tunnel — an authored ARC (motion in
       curves reads as intentional; a straight line reads as a diagram), no
       extra wobble layered under it. */
    for (const o of orbs) {
      o.g.position.z = o.z0 - flown;
      const k = clamp01(flown / (o.z0 - CAM_Z));
      const e = k * k * k * (k * (k * 6 - 15) + 10);
      const ang = o.a + ORB_SPIN * (0.35 * k + 0.65 * e);
      const r = ORB_RADIUS * (1 - e * 0.94);
      o.g.position.x = Math.cos(ang) * r;
      o.g.position.y = Math.sin(ang) * r * 0.8;
    }

    /* 2 · THE CAMERA — read straight off its own authored tracks, past the
       clamp of the sequence's own end so it simply holds there. */
    const ct = Math.min(t, END_T);
    posTrack.at(ct, pos);
    camera.position.set(pos.x, pos.y, pos.z);

    /* 3 · where it looks: the authored blend between a fixed point and the
       pack's own live centroid — the WHEN is authored, the WHERE is data */
    let n = 0;
    packAim.set(0, 0, 0);
    for (const o of orbs) {
      if (o.g.position.z > pos.z - 2) continue; // behind the lens
      packAim.add(o.g.position);
      n += 1;
    }
    if (n === 0) packAim.set(0, 0, camera.position.z - 10);
    else packAim.multiplyScalar(1 / n);
    const blend = aimTrack.at(ct);
    const target = fixedAim.clone().lerp(packAim, blend);
    // still damped, so the follow carries a little weight — but this now
    // rides UNDER an authored blend rather than being the whole of the aim
    aimed.lerp(target, 1 - Math.exp(-9 * dt));
    camera.lookAt(aimed);

    const shake = shakeAt(trauma, ct === END_T ? t : ct);
    camera.position.x += shake.x;
    camera.position.y += shake.y;
    camera.rotateZ(rollTrack.at(ct) + shake.roll);

    if (camera instanceof THREE.PerspectiveCamera) {
      const fov = fovTrack.at(ct);
      if (Math.abs(camera.fov - fov) > 0.03) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
    }
    camera.getWorldDirection(fwd);

    /* 4 · what is drawn — only what is in front of the lens */
    for (const o of orbs) {
      rel.copy(o.g.position).sub(camera.position);
      const d = rel.dot(fwd);
      const vis = o.last ? clamp01((d - 0.1) / 2.2) : clamp01((d - 1.2) / 3.5);
      o.core.material.opacity = vis;
      o.halo.material.opacity = vis * 0.95;
      // every orb gets SOME swell nearing the lens, not just the last one —
      // five identical pinpricks all the way to one sudden swell read as a
      // toggle; a shared, milder swell reads as five bodies with real mass
      const near = 1 - clamp01(d / 14);
      const swell = near * near * (o.last ? near : 1);
      o.halo.scale.setScalar(3.4 + swell * (o.last ? 24 : 3.5));
      o.core.scale.setScalar(1.1 + swell * (o.last ? 10 : 1.1));

      if (o.last && !hit && d < 0.35) {
        hit = true;
        trauma = 1;
        hitstop = 0.1;
        flashMat.color.copy(best);
      }
    }

    if (hit) {
      flashOpacity = Math.max(0, flashOpacity - dt * 5.5);
      flash.scale.setScalar(6.5);
      flash.position.copy(camera.position).addScaledVector(fwd, 2);
      flashMat.opacity = flashOpacity;
    }

    /* 5 · the ring flares in the colour of whichever orb is threading it,
       then burns over to the best as the camera settles to face it */
    for (let i = 0; i < orbs.length; i++) {
      if (i > flared && orbs[i].g.position.z <= RING_Z) {
        flared = i;
        ringMat.color.copy(colors[i]);
        ringMat.opacity = 1;
      }
    }
    const settle = clamp01((ct - 4.35) / 0.4);
    ringMat.opacity = Math.max(0.5 + settle * 0.45, ringMat.opacity - dt * 0.9);
    if (settle > 0.02) ringMat.color.lerp(best, Math.min(1, dt * 2.6 * settle));
    ring.rotation.z += dt * 0.2;

    if (stage.post) {
      stage.post.aberration.value = 0.008 + trauma * 0.06;
      stage.post.gradeAmount.value = 0.15 + settle * 0.25 + trauma * 0.35;
      stage.post.grade.value.lerp(best, Math.min(1, dt * 3));
    }
  });

  return { dispose: () => stage.dispose() };
}
