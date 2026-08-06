/**
 * Inky in three dimensions — the vinyl-toy octopus as real geometry under the
 * stage's underwater light rig. The character sheet is unchanged and lives in
 * the proportions here: matte-black dome (clearcoat = the vinyl), two big
 * white eyes (left a touch larger, pupils low-center), one short smile, gold
 * cheek dots, six stubby arms. Streak freckles are small emissive studs on
 * the dome; today's practice charges a soft teal under-glow.
 *
 * Everything is deterministic and parameter-driven; the caller animates via
 * the returned handles (bob/breathe/arm sway live in InkyHero3D's update).
 */
import * as THREE from "three";
import { DEEP } from "./stage.ts";

export interface InkyParams {
  /** Stage scale (0.42 inklet → 1 grown). */
  scale: number;
  /** Emissive freckle studs on the dome (streak, capped by caller). */
  freckles: number;
  /** 0..1 — today's practice charging the under-glow. */
  glow: number;
  awake: boolean;
}

export interface InkyBuild {
  group: THREE.Group;
  /** Idle life: bob, breathe, arm sway, freckle shimmer. */
  update: (t: number) => void;
  /** Re-aim the glow/freckles without a rebuild. */
  setCharge: (glow: number) => void;
}

const VINYL = () =>
  new THREE.MeshPhysicalMaterial({
    color: DEEP.vinyl,
    roughness: 0.5,
    clearcoat: 1,
    clearcoatRoughness: 0.28,
  });

const FACE_WHITE = () =>
  new THREE.MeshStandardMaterial({ color: 0xf3f5f7, roughness: 0.35 });

/** Dome profile — a vinyl-toy mantle: wide dome, gently tucked-in skirt. */
function domeGeometry(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const N = 26;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 0.62; // stop before a full sphere — flat-ish base
    const r = Math.sin(a);
    const y = Math.cos(a);
    // squash: wider than tall, slight skirt flare at the bottom
    pts.push(new THREE.Vector2(r * (1 + 0.06 * (1 - y)) * 0.98, y * 0.82));
  }
  pts.push(new THREE.Vector2(pts[pts.length - 1].x * 0.94, pts[pts.length - 1].y - 0.06));
  const geo = new THREE.LatheGeometry(pts, 56);
  geo.computeVertexNormals();
  return geo;
}

/** One stubby arm: a tube along a bezier, capped, tapering feel via cap size. */
function arm(angle: number, spread: number, vinyl: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const dir = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
  const out = dir.clone().multiplyScalar(spread);
  const curve = new THREE.CubicBezierCurve3(
    new THREE.Vector3(dir.x * 0.42, -0.05, dir.z * 0.42),
    new THREE.Vector3(out.x * 0.75, -0.3, out.z * 0.75),
    new THREE.Vector3(out.x, -0.62, out.z),
    new THREE.Vector3(out.x * 1.12, -0.78, out.z * 1.12),
  );
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.13, 14, false), vinyl);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.128, 18, 14), vinyl);
  const end = curve.getPoint(1);
  tip.position.copy(end);
  g.add(tube, tip);
  return g;
}

/** A flat disc snugged onto the dome surface, facing outward. */
function stud(
  radius: number,
  material: THREE.Material,
  yaw: number,
  pitch: number,
  // Generously proud of the surface: the lathe profile flares up to ~5% near
  // the skirt, and a buried smile is catastrophic where a slight float is
  // invisible at toy scale.
  proud = 0.07,
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CircleGeometry(radius, 32), material);
  // Place on a unit-ish dome (matches domeGeometry's 0.98 / 0.82 squash).
  const n = new THREE.Vector3(
    Math.sin(pitch) * Math.sin(yaw),
    Math.cos(pitch) * 0.84,
    Math.sin(pitch) * Math.cos(yaw),
  ).normalize();
  const p = new THREE.Vector3(n.x * 0.98, n.y * 0.82, n.z * 0.98).multiplyScalar(1 + proud);
  m.position.copy(p);
  m.lookAt(p.clone().add(n));
  return m;
}

export function buildInky(params: InkyParams): InkyBuild {
  const group = new THREE.Group();
  const vinyl = VINYL();
  const white = FACE_WHITE();
  const pupil = new THREE.MeshStandardMaterial({ color: 0x101318, roughness: 0.4 });
  const cheek = new THREE.MeshStandardMaterial({ color: DEEP.gold, roughness: 0.55 });

  // group (caller-owned transform) → bob (idle drift) → body (breathes).
  // The bob lives on its own inner node so update() never clobbers the
  // position a scene gave the group.
  const bob = new THREE.Group();
  group.add(bob);
  const body = new THREE.Group();
  bob.add(body);

  const dome = new THREE.Mesh(domeGeometry(), vinyl);
  body.add(dome);

  // --- the locked face (front = +Z) ---
  const eyeL = stud(0.19, white, -0.32, 1.12);
  const eyeR = stud(0.17, white, 0.34, 1.13);
  body.add(eyeL, eyeR);
  const pupils: THREE.Mesh[] = [];
  const lids: THREE.Mesh[] = [];
  if (params.awake) {
    const pL = stud(0.085, pupil, -0.27, 1.16, 0.085);
    const pR = stud(0.075, pupil, 0.29, 1.17, 0.085);
    pupils.push(pL, pR);
    body.add(pL, pR);
  } else {
    // asleep: thin closed-lid arcs
    for (const [yaw, r] of [
      [-0.32, 0.15],
      [0.34, 0.135],
    ] as const) {
      const lid = new THREE.Mesh(new THREE.TorusGeometry(r, 0.022, 8, 24, Math.PI), pupil);
      const anchor = stud(0.001, pupil, yaw, 1.12, 0.085);
      lid.position.copy(anchor.position);
      lid.quaternion.copy(anchor.quaternion);
      lid.rotateZ(Math.PI);
      lids.push(lid);
      body.add(lid);
      anchor.geometry.dispose();
    }
  }
  // the smile — one short thick arc, never wider
  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.032, 10, 24, Math.PI), white);
  const smileAnchor = stud(0.001, white, 0.01, 1.38, 0.08);
  smile.position.copy(smileAnchor.position);
  smile.quaternion.copy(smileAnchor.quaternion);
  smile.rotateZ(Math.PI);
  smileAnchor.geometry.dispose();
  body.add(smile);
  // gold cheeks
  body.add(stud(0.093, cheek, -0.78, 1.28), stud(0.088, cheek, 0.8, 1.3));

  // --- six arms — front-left/front-right/sides/back, a stable toy stance ---
  const arms: THREE.Group[] = [];
  const angles = [-1.1, -0.55, -0.05, 0.5, 1.05, Math.PI + 0.35];
  for (const a of angles) {
    const g = arm(a + Math.PI / 2, 1.05 + 0.12 * Math.sin(a * 3.1), vinyl);
    arms.push(g);
    body.add(g);
  }

  // --- streak freckles: emissive studs, golden-angle over the dome's back ---
  const freckleMats: THREE.MeshStandardMaterial[] = [];
  const n = Math.max(0, Math.min(params.freckles, 14));
  for (let i = 0; i < n; i++) {
    const a = i * 2.399963;
    const yaw = Math.PI + Math.cos(a) * 1.4; // rear hemisphere
    const pitch = 0.5 + 0.5 * ((i * 0.618) % 1);
    const m = new THREE.MeshStandardMaterial({
      color: DEEP.teal,
      emissive: DEEP.teal,
      emissiveIntensity: 1.6,
      roughness: 0.4,
    });
    freckleMats.push(m);
    const s = stud(0.028 + ((i * 7) % 3) * 0.007, m, yaw, pitch, 0.075);
    body.add(s);
  }

  // --- the charge: a soft teal light breathing under him ---
  const under = new THREE.PointLight(DEEP.teal, 0, 4, 2);
  under.position.set(0, -0.9, 0.4);
  group.add(under);

  const setCharge = (glow: number) => {
    under.intensity = 1.5 + glow * 7;
  };
  setCharge(params.glow);

  group.scale.setScalar(params.scale);

  const update = (t: number) => {
    bob.position.y = Math.sin(t * 0.55) * 0.07;
    const breathe = 1 + Math.sin(t * 0.9) * 0.012;
    body.scale.set(1 / breathe ** 0.4, breathe, 1 / breathe ** 0.4);
    arms.forEach((a, i) => {
      a.rotation.y = Math.sin(t * 0.6 + i * 1.7) * 0.05;
      a.rotation.x = Math.sin(t * 0.45 + i * 2.3) * 0.03;
    });
    freckleMats.forEach((m, i) => {
      m.emissiveIntensity = 1.2 + Math.sin(t * 0.8 + i * 1.9) * 0.7;
    });
  };

  return { group, update, setCharge };
}

/** The pre-hatch edition: a softly lit capsule egg with a curled shadow inside. */
export function buildEgg(): InkyBuild {
  const group = new THREE.Group();
  const bob = new THREE.Group();
  group.add(bob);
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(0.85, 48, 32),
    new THREE.MeshPhysicalMaterial({
      color: 0xdcebf2,
      roughness: 0.25,
      clearcoat: 1,
      transparent: true,
      opacity: 0.22,
    }),
  );
  shell.scale.set(0.82, 1, 0.82);
  const inner = new THREE.Mesh(
    new THREE.SphereGeometry(0.42, 32, 24),
    new THREE.MeshPhysicalMaterial({ color: DEEP.vinyl, roughness: 0.5, clearcoat: 1 }),
  );
  inner.scale.set(1, 0.85, 1);
  inner.position.y = -0.1;
  const spark = new THREE.PointLight(DEEP.teal, 3, 5, 2);
  spark.position.set(0, 0.1, 0.6);
  bob.add(shell, inner, spark);
  const update = (t: number) => {
    bob.position.y = Math.sin(t * 0.5) * 0.05;
    spark.intensity = 2.4 + Math.sin(t * 1.3) * 1.2;
    inner.rotation.z = Math.sin(t * 0.4) * 0.08;
  };
  return { group, update, setCharge: () => {} };
}
