/**
 * THE APPROACH — the opener a ×5 earns, and the shot the run is built around.
 *
 * Five orbs, one per draw, each already carrying its own tier colour, come
 * from BEHIND the lens and tear away from it down the tunnel toward a ring
 * hanging in the deep. The camera holds that forward view while they pass it,
 * then swings around to a profile as they string out along the axis, so the
 * crossing reads as five lit beads threading one glowing hoop — a shape that
 * is only legible from the side, which is exactly why the camera goes there.
 * The ring flares in the colour of whichever orb is passing through it.
 *
 * The best of the five crosses LAST, and its colour takes the frame; the DOM
 * flood over the top carries that colour into the first reveal, so the cut is
 * a continuation rather than a jump.
 *
 * NOTHING HERE DECIDES ANYTHING. The ledger was written before a frame
 * rendered, so this is a display order over facts that already exist —
 * reordering it cannot touch odds or pity. Telling the child the good news on
 * the way in is the opposite of suspense-farming, and it is why the colours
 * are on the orbs from the first frame rather than resolved at the ring.
 */
import * as THREE from "three";
import { createStage } from "./stage.ts";
import { glowTexture } from "./gateScene.ts";

export interface OrbOpts {
  /** One colour per draw, in the order they should cross. Best LAST. */
  colors: string[];
}

export interface OrbHandle {
  dispose(): void;
}

const NEUTRAL = new THREE.Color("#cfe3f5");
/** Where the ring hangs, and how fast an orb travels. */
const RING_Z = -15;
const ORB_SPEED = 26;
/** An orb is only drawn once it is this far in front of the lens. */
const VISIBLE_AT = 7;

export function createOrbs(host: HTMLElement, opts: OrbOpts): OrbHandle | null {
  const stage = createStage(host, { unlit: true, snow: false, fogDensity: 0.026, fov: 62 });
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
  });
  const ring = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const m = new THREE.Mesh(new THREE.TorusGeometry(2.4 + i * 0.5, 0.03, 8, 120), ringMat);
    m.position.z = -i * 0.5;
    ring.add(m);
  }
  ring.position.z = RING_Z;
  scene.add(ring);

  /* the tunnel it hangs in, so the ring has somewhere to BE. Without depth
     behind it the ring is a circle on a black card again. */
  const tubeMat = new THREE.MeshBasicMaterial({
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });
  const tubeGeo = new THREE.TorusGeometry(1, 0.014, 6, 80);
  for (let i = 0; i < 20; i++) {
    const m = new THREE.Mesh(tubeGeo, tubeMat);
    m.position.z = RING_Z - 3 - i * 2.4;
    m.scale.setScalar(2.6 + ((i * 0.618) % 1) * 1.6);
    m.rotation.x = (((i * 0.7548) % 1) - 0.5) * 0.3;
    scene.add(m);
  }

  /* the orbs: a white core inside a wide coloured halo, so each blooms its
     own tier without a post pass */
  const orbs = colors.map((c, i) => {
    const g = new THREE.Group();
    const core = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glow,
        color: 0xffffff,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    core.scale.setScalar(0.7);
    g.userData.core = core;
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glow,
        color: c,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    halo.scale.setScalar(2.4);
    g.userData.halo = halo;
    g.add(halo, core);
    // a ring formation, so they read as five distinct things and not one smear
    const a = (i / Math.max(1, colors.length)) * Math.PI * 2;
    g.userData.x = Math.cos(a) * 1.15;
    g.userData.y = Math.sin(a) * 0.85;
    // spawn BEHIND the lens, staggered, best last
    g.userData.z0 = 16 + i * 3.2;
    g.position.set(g.userData.x as number, g.userData.y as number, g.userData.z0 as number);
    scene.add(g);
    return g;
  });

  const home = new THREE.Vector3(0, 0, 9);
  const side = new THREE.Vector3(15.5, 3.2, RING_Z + 5);
  const look = new THREE.Vector3(0, 0, RING_Z);
  let t = 0;
  let flared = -1;

  stage.start((_now, dt) => {
    t += dt;

    // the orbs tear away from the lens, converging on the ring's mouth
    for (const g of orbs) {
      const z0 = g.userData.z0 as number;
      g.position.z = z0 - t * ORB_SPEED;
      const k = Math.max(0, Math.min(1, (z0 - g.position.z) / 26));
      g.position.x = (g.userData.x as number) * (1 - k * 0.55);
      g.position.y = (g.userData.y as number) * (1 - k * 0.55);
      // THEY COME FROM BEHIND, so they are not there until they are in front:
      // an additive sprite sitting on the near plane is a foot-wide white
      // blowout that washes the whole frame, and it is also a lie — the orb
      // is behind the lens at that moment and should not be visible at all.
      const vis = Math.max(0, Math.min(1, (VISIBLE_AT - g.position.z) / 3.5));
      (g.userData.core as THREE.Sprite).material.opacity = vis;
      (g.userData.halo as THREE.Sprite).material.opacity = vis * 0.95;
    }

    // the ring flares in the colour of whichever orb is crossing it
    for (let i = 0; i < orbs.length; i++) {
      if (i > flared && orbs[i].position.z <= RING_Z) {
        flared = i;
        ringMat.color.copy(colors[i]);
        ringMat.opacity = 1;
      }
    }
    ringMat.opacity = Math.max(0.55, ringMat.opacity - dt * 0.9);
    ring.rotation.z += dt * 0.25;

    // THE CAMERA. Forward while they pass the lens, then around to profile —
    // smoothstepped, so it is one continuous move and never a cut.
    const swing = Math.max(0, Math.min(1, (t - 0.75) / 0.95));
    const s = swing * swing * (3 - 2 * swing);
    camera.position.lerpVectors(home, side, s);
    camera.position.y += Math.sin(t * 0.8) * 0.12;
    camera.lookAt(look);
    if (camera instanceof THREE.PerspectiveCamera) {
      // a shove of field of view on the way past: the lens feels the speed
      const fov = 62 + 10 * Math.sin(Math.min(1, t / 0.8) * Math.PI);
      if (Math.abs(camera.fov - fov) > 0.05) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
    }

    // the last orb through takes the frame with it
    if (flared === orbs.length - 1) {
      ringMat.color.copy(best);
      ringMat.opacity = Math.min(1, ringMat.opacity + dt * 3);
    }
  });

  return { dispose: () => stage.dispose() };
}
