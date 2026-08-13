/**
 * The Deep's treasures in three dimensions — every honor as a small museum
 * piece under the stage's underwater light rig, plus the barnacled concretion
 * they are pried out of during the ceremony.
 *
 * Mesh counterpart of ../treasures.tsx: same taxonomy (hours = accretion line,
 * streak = light line, aw-* = honors), same palette, but the realism lives in
 * the materials — nacre iridescence, clearcoat, rationed emissive glow — while
 * the shapes stay chunky and toy-like. Deterministic throughout (no
 * Math.random); every build is fresh so callers can dispose the whole group.
 * Only the glow sprite texture is cached.
 */
import * as THREE from "three";
import { DEEP } from "./stage.ts";

export interface TreasureBuild {
  group: THREE.Group;
  update?: (t: number) => void;
}

export interface ConcretionBuild {
  group: THREE.Group;
  setState(seam: number, cracks: number, split: number): void;
  update?: (t: number) => void;
}

/* ---------- deterministic + geometry helpers ---------- */

const frac = (x: number): number => x - Math.floor(x);
const rnd = (i: number, salt = 0): number => frac(Math.sin(i * 127.1 + salt * 311.7 + 0.71) * 43758.5453);

/** Cheap smooth 3-D noise, roughly [-1, 1]. */
const n3 = (x: number, y: number, z: number, s: number): number =>
  Math.sin(x * 2.3 + s) * Math.sin(y * 1.9 + s * 1.3) * 0.45 +
  Math.sin((x + z) * 3.1 + y * 1.1 + s * 2.1) * 0.35 +
  Math.sin(y * 4.7 + z * 3.9 + s * 0.7) * 0.2;

/** Merge coincident vertices so displaced polyhedra shade smooth, not faceted. */
function weld(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = src.getAttribute("position") as THREE.BufferAttribute;
  const seen = new Map<string, number>();
  const verts: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let at = seen.get(key);
    if (at === undefined) {
      at = verts.length / 3;
      seen.set(key, at);
      verts.push(x, y, z);
    }
    index.push(at);
  }
  src.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(index);
  return geo;
}

/** Displace vertices along their normals by smooth noise, then re-smooth. */
function bumpy(geo: THREE.BufferGeometry, amp: number, freq: number, salt: number): void {
  geo.computeVertexNormals();
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const nor = geo.getAttribute("normal") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const d = amp * n3(x * freq, y * freq, z * freq, salt);
    pos.setXYZ(i, x + nor.getX(i) * d, y + nor.getY(i) * d, z + nor.getZ(i) * d);
  }
  geo.computeVertexNormals();
}

/* ---------- material language ---------- */

const phys = (o: THREE.MeshPhysicalMaterialParameters): THREE.MeshPhysicalMaterial => new THREE.MeshPhysicalMaterial(o);
const std = (o: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial => new THREE.MeshStandardMaterial(o);

/** Pearl nacre — clearcoat over full iridescence. Overrides tune the variants. */
const nacreMat = (over: THREE.MeshPhysicalMaterialParameters = {}): THREE.MeshPhysicalMaterial =>
  phys({
    color: 0xf2ecf1,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.15,
    iridescence: 1,
    iridescenceIOR: 1.3,
    iridescenceThicknessRange: [120, 420],
    ...over,
  });
const glassMat = (color: number, opacity: number, roughness = 0.35): THREE.MeshPhysicalMaterial =>
  phys({ color, transparent: true, opacity, roughness, clearcoat: 1, clearcoatRoughness: 0.25, depthWrite: false });
const brassMat = (): THREE.MeshStandardMaterial =>
  std({ color: 0xb98a3a, metalness: 0.85, roughness: 0.35, side: THREE.DoubleSide });
const terraMat = (): THREE.MeshStandardMaterial => std({ color: 0xa3641e, roughness: 0.9, side: THREE.DoubleSide });
const boneMat = (): THREE.MeshStandardMaterial => std({ color: 0xd8d4c8, roughness: 0.85 });
const emberMat = (color: number, emissive: number, intensity: number): THREE.MeshStandardMaterial =>
  std({ color, emissive, emissiveIntensity: intensity, roughness: 0.5 });

let glowTex: THREE.CanvasTexture | null = null;
function makeGlowTexture(): THREE.CanvasTexture {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.45)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

/** One additive halo sprite (the rationed glow — at most one per treasure). */
function glow(color: number, scale: number, opacity: number): THREE.Sprite {
  const m = new THREE.SpriteMaterial({
    map: makeGlowTexture(), color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const sprite = new THREE.Sprite(m);
  sprite.scale.setScalar(scale);
  return sprite;
}

const mesh = (g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh => new THREE.Mesh(g, m);

/** Position (and optionally rotate) an object, returning it — kills boilerplate. */
function put<T extends THREE.Object3D>(o: T, x: number, y: number, z = 0, rx = 0, ry = 0, rz = 0): T {
  o.position.set(x, y, z);
  if (rx || ry || rz) o.rotation.set(rx, ry, rz);
  return o;
}

const grp = (...objs: THREE.Object3D[]): THREE.Group => {
  const g = new THREE.Group();
  g.add(...objs);
  return g;
};

const lathe = (profile: [number, number][], m: THREE.Material, segs = 64): THREE.Mesh =>
  mesh(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segs), m);

/** A tapered log-spiral shell (ammonite / ammolite), whorls in the XY plane. */
function spiralShell(m: THREE.MeshPhysicalMaterial, tube: number): THREE.Mesh {
  m.side = THREE.DoubleSide;
  const thMax = 2.6 * Math.PI * 2;
  const k = Math.log(2.2) / (Math.PI * 2);
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 160; i++) {
    const th = (i / 160) * thMax;
    const r = 0.62 * Math.exp(k * (th - thMax));
    pts.push(new THREE.Vector3(Math.cos(th) * r, Math.sin(th) * r, 0.05 * (1 - i / 160)));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const segs = 220;
  const geo = new THREE.TubeGeometry(curve, segs, tube, 24);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const ringSize = 25; // radialSegments + 1
  const p = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = Math.min(1, Math.floor(i / ringSize) / segs);
    curve.getPointAt(t, c);
    p.fromBufferAttribute(pos, i).sub(c).multiplyScalar(0.15 + 0.85 * t).add(c);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  geo.computeVertexNormals();
  return mesh(geo, m);
}

/* ---------- the accretion line (hours) ---------- */

function tH1(): TreasureBuild { // keshi seed pearl — tiny, matte, humble
  const pearl = mesh(new THREE.SphereGeometry(0.34, 48, 32), nacreMat({ roughness: 0.38, clearcoat: 0.35, iridescence: 0.45 }));
  pearl.scale.set(1, 0.93, 0.97);
  return { group: grp(pearl) };
}

function tH5(): TreasureBuild { // baroque pearl — irregular, honest
  const geo = weld(new THREE.IcosahedronGeometry(0.56, 4));
  bumpy(geo, 0.1, 2.1, 5);
  return { group: grp(mesh(geo, nacreMat())) };
}

function tH10(): TreasureBuild { // mabé blister, still fused to its shell disc
  const disc = mesh(new THREE.CylinderGeometry(0.7, 0.76, 0.14, 48), std({ color: 0x8a93a8, roughness: 0.55, metalness: 0.1 }));
  const blister = mesh(new THREE.SphereGeometry(0.42, 48, 32, 0, Math.PI * 2, 0, Math.PI / 2), nacreMat());
  const skirt = mesh(new THREE.TorusGeometry(0.42, 0.05, 16, 48), nacreMat());
  const group = grp(put(disc, 0, -0.2), put(blister, 0, -0.14), put(skirt, 0, -0.13, 0, Math.PI / 2));
  group.rotation.x = 0.22;
  return { group };
}

function tH25(): TreasureBuild { // abalone nacre shard — first true iridescence
  const shape = new THREE.Shape().moveTo(-0.6, -0.38);
  for (const [x, y] of [[0.48, -0.56], [0.66, 0.18], [-0.08, 0.6], [-0.64, 0.16]] as const) shape.lineTo(x, y);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.08, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.045, bevelSegments: 3, curveSegments: 8,
  });
  geo.center();
  const m = nacreMat({ color: 0xcfe0dc, roughness: 0.25, iridescenceThicknessRange: [100, 700] });
  return { group: grp(put(mesh(geo, m), 0, 0, 0, -0.95, 0.15, 0.1)) };
}

function tH50(): TreasureBuild { // black-lip pearl — oil-slick sheen on a dark base
  return { group: grp(mesh(new THREE.SphereGeometry(0.58, 48, 32), nacreMat({ color: 0x2c3140, roughness: 0.18 }))) };
}

function tH100(): TreasureBuild { // pearl cluster in an open oyster
  const shell = phys({ color: 0x9aa5b8, roughness: 0.4, clearcoat: 0.6, iridescence: 0.5, iridescenceIOR: 1.3, side: THREE.DoubleSide });
  const valve = (): THREE.BufferGeometry => {
    const geo = new THREE.SphereGeometry(0.55, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2);
    geo.scale(1, 0.45, 1);
    return geo;
  };
  const group = grp(put(mesh(valve(), shell), 0, -0.12, 0, Math.PI), put(mesh(valve(), shell), 0, 0.08, -0.4, -2.2));
  const pearls = [[-0.16, -0.02, 0.06, 0.23], [0.17, -0.05, -0.04, 0.18], [0.06, -0.07, 0.24, 0.14]] as const;
  for (const [x, y, z, r] of pearls) group.add(put(mesh(new THREE.SphereGeometry(r, 48, 32), nacreMat()), x, y, z));
  group.rotation.x = 0.15;
  return { group };
}

function tH250(): TreasureBuild { // pearlized ammonite — deep time
  return { group: grp(put(spiralShell(nacreMat(), 0.24), 0, 0, 0, -0.2, 0.25)) };
}

function tH500(): TreasureBuild { // full-spectrum ammolite whorl — maximum iridescence
  const m = nacreMat({ color: 0xd9d2e4, roughness: 0.25, iridescenceThicknessRange: [100, 700] });
  return { group: grp(put(spiralShell(m, 0.27), 0, 0, 0, -0.2, 0.25)) };
}

function tH1000(): TreasureBuild { // the Pearl of the Deep — lit from within
  const skin = nacreMat({ transparent: true, opacity: 0.92, emissive: 0x9fe8dc, emissiveIntensity: 0.35 });
  const coreM = emberMat(0xffffff, 0xeafffb, 2.5);
  const halo = glow(0x7ef0da, 2.3, 0.5);
  const group = grp(mesh(new THREE.SphereGeometry(0.3, 32, 24), coreM), mesh(new THREE.SphereGeometry(0.6, 48, 32), skin), halo);
  return {
    group,
    update: (t) => {
      coreM.emissiveIntensity = 2.3 + 0.5 * Math.sin(t * 1.3);
      halo.material.opacity = 0.42 + 0.14 * Math.sin(t * 1.3 + 0.8);
    },
  };
}

/* ---------- the light line (streak) ---------- */

function tS3(): TreasureBuild { // frosted sea-glass pebble with a faint ember inside
  const geo = weld(new THREE.IcosahedronGeometry(0.42, 3));
  bumpy(geo, 0.055, 3.2, 9);
  const emberA = emberMat(0xffdf9e, 0xffc266, 1.6);
  const group = grp(mesh(new THREE.SphereGeometry(0.1, 24, 16), emberA), mesh(geo, glassMat(0x9fd8cf, 0.55, 0.5)));
  return { group, update: (t) => { emberA.emissiveIntensity = 1.5 + 0.35 * Math.sin(t * 2.1) + 0.15 * Math.sin(t * 5.3); } };
}

function tS7(): TreasureBuild { // barnacled glass fishing float, rope cross still knotted on
  const rope = std({ color: 0x8a7a5c, roughness: 0.9 });
  const ringGeo = new THREE.TorusGeometry(0.58, 0.032, 12, 64);
  const group = grp(mesh(ringGeo, rope), put(mesh(ringGeo.clone(), rope), 0, 0, 0, 0, Math.PI / 2));
  const crust = std({ color: 0xc9c2ae, roughness: 0.9 });
  for (let i = 0; i < 4; i++) {
    const th = 0.9 + i * 2.4, cy = (rnd(i, 7) - 0.5) * 1.3, sr = Math.sqrt(1 - cy * cy);
    const dir = new THREE.Vector3(Math.cos(th) * sr, cy, Math.sin(th) * sr);
    const dome = mesh(new THREE.SphereGeometry(0.07 + rnd(i, 8) * 0.05, 24, 16), crust);
    dome.position.copy(dir).multiplyScalar(0.55);
    dome.scale.set(1, 1, 0.55);
    dome.lookAt(dir.x * 2, dir.y * 2, dir.z * 2);
    group.add(dome);
  }
  group.add(mesh(new THREE.SphereGeometry(0.56, 48, 32), glassMat(0x3f7d84, 0.6, 0.3)));
  group.rotation.z = 0.2;
  return { group };
}

function tS14(): TreasureBuild { // vial of dinoflagellates — living light drifting in the glass
  const body = mesh(new THREE.CylinderGeometry(0.24, 0.24, 1.04, 32), glassMat(0xcfe6ef, 0.42, 0.3));
  const cap = mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.16, 32), std({ color: 0x8a93a8, metalness: 0.6, roughness: 0.5 }));
  const N = 26;
  const base = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    base[i * 3] = (rnd(i, 1) - 0.5) * 0.32;
    base[i * 3 + 1] = (rnd(i, 2) - 0.5) * 0.82;
    base[i * 3 + 2] = (rnd(i, 3) - 0.5) * 0.32;
  }
  const pgeo = new THREE.BufferGeometry();
  pgeo.setAttribute("position", new THREE.BufferAttribute(base.slice(), 3));
  const motes = new THREE.Points(pgeo, new THREE.PointsMaterial({
    color: 0x7ef0da, size: 0.05, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  const group = grp(motes, body, put(cap, 0, 0.58));
  group.rotation.z = 0.16;
  return {
    group,
    update: (t) => {
      const attr = pgeo.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i < N; i++) {
        attr.setXYZ(i, base[i * 3] + 0.05 * Math.sin(t * 0.7 + i * 2.4),
          base[i * 3 + 1] + 0.09 * Math.sin(t * 0.45 + i * 1.7),
          base[i * 3 + 2] + 0.05 * Math.cos(t * 0.6 + i * 3.1));
      }
      attr.needsUpdate = true;
    },
  };
}

function tS30(): TreasureBuild { // siphonophore strand — the streak literalized as a chain of lights
  const raw = [[-0.68, -0.6, 0.06], [-0.3, -0.28, -0.1], [-0.34, 0.06, 0.08], [0.06, 0.3, -0.06], [0.36, 0.48, 0.1], [0.7, 0.66, 0]] as const;
  const curve = new THREE.CatmullRomCurve3(raw.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  const stemM = std({ color: 0xbcd0f0, transparent: true, opacity: 0.5, roughness: 0.6 });
  const group = grp(mesh(new THREE.TubeGeometry(curve, 64, 0.018, 12), stemM));
  const mats: THREE.MeshStandardMaterial[] = [];
  const p = new THREE.Vector3();
  for (let i = 0; i < 6; i++) {
    const col = i % 3 === 0 ? DEEP.teal : i % 3 === 1 ? DEEP.violet : 0xff9ac4;
    const m = emberMat(col, col, 1.8);
    mats.push(m);
    const bead = mesh(new THREE.SphereGeometry(0.1 + 0.03 * rnd(i, 4), 32, 24), m);
    curve.getPointAt(i / 5, p);
    bead.position.copy(p);
    group.add(bead);
  }
  return { group, update: (t) => mats.forEach((m, i) => { m.emissiveIntensity = 1.6 + 0.7 * Math.sin(t * 1.25 + i * 1.05); }) };
}

function tS60(): TreasureBuild { // ship's oil lamp, still burning
  const brass = brassMat();
  const base = lathe([[0, -0.62], [0.36, -0.62], [0.38, -0.5], [0.16, -0.42], [0.28, -0.26], [0.32, -0.1], [0.2, -0.02], [0.08, 0]], brass);
  const chimGlass = glassMat(0xf3e7c9, 0.35, 0.4);
  chimGlass.side = THREE.DoubleSide;
  const chimney = lathe([[0.19, 0], [0.24, 0.16], [0.2, 0.36], [0.15, 0.5]], chimGlass, 48);
  const flameM = emberMat(0xffe6ae, 0xffb347, 2.4);
  const flame = mesh(new THREE.ConeGeometry(0.06, 0.2, 16), flameM);
  const halo = glow(0xffcf7a, 0.65, 0.45);
  const group = grp(base, chimney, put(flame, 0, 0.16), put(halo, 0, 0.18),
    put(mesh(new THREE.CylinderGeometry(0.17, 0.19, 0.06, 32), brass), 0, 0.53),
    put(mesh(new THREE.TorusGeometry(0.12, 0.02, 10, 40), brass), 0, 0.62));
  return {
    group,
    update: (t) => {
      flame.scale.y = 1 + 0.16 * Math.sin(t * 9.1) + 0.09 * Math.sin(t * 13.7);
      flameM.emissiveIntensity = 2.2 + 0.5 * Math.sin(t * 11.3 + 1);
      halo.material.opacity = 0.38 + 0.12 * Math.sin(t * 9.7);
    },
  };
}

function tS100(): TreasureBuild { // Fresnel lens fragment — a drowned lighthouse's eye
  const glass = glassMat(0xd8ecef, 0.5, 0.32);
  const eye = mesh(new THREE.SphereGeometry(0.07, 24, 16), emberMat(0xffecbd, 0xffd98f, 1.5));
  const group = grp(put(eye, 0, -0.05), mesh(new THREE.BoxGeometry(0.9, 1.12, 0.16), glass));
  for (let i = 0; i < 4; i++) {
    const ridge = mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.8, 24), glass);
    group.add(put(ridge, 0, -0.36 + i * 0.24, 0.09, 0, 0, Math.PI / 2));
  }
  group.rotation.set(-0.12, 0.18, 0.05);
  return { group };
}

function tS200(): TreasureBuild { // The Beacon — a standing column of light
  const base = lathe([[0, -0.86], [0.42, -0.86], [0.42, -0.76], [0.2, -0.68], [0.15, -0.6], [0, -0.6]],
    std({ color: 0x2c3a4a, metalness: 0.4, roughness: 0.55 }));
  const coreM = new THREE.MeshBasicMaterial({ color: 0xeafffb, transparent: true, opacity: 0.95 });
  const auraM = new THREE.MeshBasicMaterial({
    color: DEEP.teal, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const group = grp(base, put(glow(0x9ffbe9, 1.7, 0.5), 0, 0.3),
    put(mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.48, 24), coreM), 0, 0.14),
    put(mesh(new THREE.CylinderGeometry(0.2, 0.24, 1.48, 32, 1, true), auraM), 0, 0.14));
  return {
    group,
    update: (t) => {
      auraM.opacity = 0.18 + 0.06 * Math.sin(t * 1.7);
      coreM.opacity = 0.85 + 0.1 * Math.sin(t * 2.3 + 1);
    },
  };
}

/* ---------- the honors (awards.ts) ---------- */

function tCowrie(): TreasureBuild { // glossy cowrie — the slit suggested on the underside
  const m = phys({ color: 0xf0e6ec, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.1, iridescence: 0.35, iridescenceIOR: 1.3 });
  const body = mesh(new THREE.SphereGeometry(0.55, 48, 32), m);
  body.scale.set(1.15, 0.76, 0.9);
  const slit = mesh(new THREE.BoxGeometry(0.68, 0.05, 0.12), std({ color: 0x6e5468, roughness: 0.7 }));
  const group = grp(body, put(slit, 0, -0.4));
  group.rotation.z = -0.25;
  return { group };
}

function tEngraved(): TreasureBuild { // limpet cone with engraved ring lines
  const m = nacreMat({ color: 0xe9e2e6, roughness: 0.3, iridescence: 0.5, side: THREE.DoubleSide });
  const group = grp(lathe([[0, -0.3], [0.66, -0.3], [0.52, -0.16], [0.34, 0.02], [0.18, 0.22], [0.06, 0.36], [0, 0.4]], m));
  const lineM = std({ color: 0x9c8ea8, roughness: 0.6 });
  for (const [r, y] of [[0.54, -0.17], [0.36, 0.01], [0.2, 0.21]] as const) {
    group.add(put(mesh(new THREE.TorusGeometry(r, 0.013, 8, 64), lineM), 0, y, 0, Math.PI / 2));
  }
  group.rotation.x = 0.18;
  return { group };
}

function tShard(): TreasureBuild { // amphora pottery shard — a curved terracotta fragment
  const geo = new THREE.SphereGeometry(0.85, 48, 32, 0, 1.25, 0.95, 1.05);
  geo.center();
  return { group: grp(put(mesh(geo, terraMat()), 0, 0, 0, 0.35, -0.9, 0.1)) };
}

function tAmphora(): TreasureBuild { // the intact amphora, both handles home
  const terra = terraMat();
  const body = lathe([
    [0, -0.72], [0.2, -0.72], [0.24, -0.64], [0.14, -0.56], [0.3, -0.38], [0.42, -0.1],
    [0.38, 0.12], [0.26, 0.3], [0.15, 0.42], [0.14, 0.56], [0.2, 0.62], [0.21, 0.66],
  ], terra);
  const group = grp(body);
  for (const s of [-1, 1]) {
    const handle = mesh(new THREE.TorusGeometry(0.16, 0.04, 12, 32, Math.PI), terra);
    handle.scale.set(1.35, 1, 1);
    group.add(put(handle, 0.22 * s, 0.42, 0, 0, 0, (-Math.PI / 2) * s));
  }
  return { group };
}

function tBell(): TreasureBuild { // the ship's bell, brass under the crust
  const brass = brassMat();
  const body = lathe([
    [0.46, -0.46], [0.48, -0.38], [0.4, -0.32], [0.3, -0.16], [0.22, 0.06], [0.17, 0.3], [0.15, 0.44], [0.1, 0.5], [0, 0.52],
  ], brass);
  const clapper = mesh(new THREE.SphereGeometry(0.08, 24, 16), std({ color: 0x6e4f1d, metalness: 0.7, roughness: 0.5 }));
  const group = grp(body, put(mesh(new THREE.TorusGeometry(0.07, 0.024, 10, 40), brass), 0, 0.58), put(clapper, 0, -0.44));
  group.rotation.z = 0.06;
  return { group };
}

function tVertebra(): TreasureBuild { // whale-fall vertebra — centrum, arch, processes
  const bone = boneMat();
  const centrum = put(mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.34, 48), bone), 0, 0, 0, Math.PI / 2);
  const arch = put(mesh(new THREE.TorusGeometry(0.18, 0.06, 12, 40, Math.PI), bone), 0, 0.28);
  arch.scale.z = 0.7;
  const spinous = put(mesh(new THREE.ConeGeometry(0.09, 0.46, 20), bone), 0, 0.6, -0.05, -0.3);
  spinous.scale.z = 0.55;
  const group = grp(centrum, arch, spinous);
  for (const s of [-1, 1]) {
    const wing = put(mesh(new THREE.ConeGeometry(0.08, 0.44, 20), bone), 0.42 * s, 0.12, 0, 0, 0, -s * (Math.PI / 2 - 0.25));
    wing.scale.z = 0.5;
    group.add(wing);
  }
  group.rotation.set(0.25, 0.4, 0);
  return { group };
}

function tSkull(): TreasureBuild { // stylized whale skull — smooth elongated bone forms
  const bone = boneMat();
  const cranium = put(mesh(new THREE.SphereGeometry(0.42, 48, 32), bone), -0.34, 0.04);
  cranium.scale.set(1.12, 0.82, 0.94);
  const rostrum = put(mesh(new THREE.SphereGeometry(0.3, 48, 32), bone), 0.28, -0.04);
  rostrum.scale.set(2.05, 0.5, 0.6);
  const brow = put(mesh(new THREE.SphereGeometry(0.2, 32, 24), bone), -0.02, 0.1);
  brow.scale.set(1.4, 0.6, 0.8);
  const socketM = std({ color: 0x6d6a60, roughness: 0.9 });
  const group = grp(cranium, rostrum, brow);
  for (const s of [-1, 1]) group.add(put(mesh(new THREE.SphereGeometry(0.055, 20, 14), socketM), -0.05, -0.02, 0.3 * s));
  group.rotation.y = -0.5;
  return { group };
}

function tPebble(): TreasureBuild { // shore-worn pebble, flat and matte
  const geo = weld(new THREE.IcosahedronGeometry(0.52, 3));
  bumpy(geo, 0.05, 2.4, 13);
  const stone = mesh(geo, std({ color: 0x8fa6b8, roughness: 0.92 }));
  stone.scale.set(1.12, 0.48, 0.85);
  return { group: grp(stone) };
}

/* ---------- registry ---------- */

const BUILDERS: Record<string, () => TreasureBuild> = {
  h1: tH1, h5: tH5, h10: tH10, h25: tH25, h50: tH50, h100: tH100, h250: tH250, h500: tH500, h1000: tH1000,
  s3: tS3, s7: tS7, s14: tS14, s30: tS30, s60: tS60, s100: tS100, s200: tS200,
  "aw-cowrie": tCowrie, "aw-engraved": tEngraved, "aw-shard": tShard, "aw-amphora": tAmphora,
  "aw-bell": tBell, "aw-vertebra": tVertebra, "aw-skull": tSkull, "aw-pebble": tPebble,
};

/** Build one treasure by artId; unknown ids fall back to the seed pearl. */
export function buildTreasure(artId: string): TreasureBuild {
  return (BUILDERS[artId] ?? tH1)();
}

/* ---------- the concretion ---------- */

/** Partition an indexed geometry's triangles by centroid y, keeping the smooth normals. */
function splitByY(geo: THREE.BufferGeometry): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const nor = geo.getAttribute("normal") as THREE.BufferAttribute;
  const idx = geo.getIndex()!;
  const top = { p: [] as number[], n: [] as number[] }, bot = { p: [] as number[], n: [] as number[] };
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
    const side = pos.getY(a) + pos.getY(b) + pos.getY(c) >= 0 ? top : bot;
    for (const v of [a, b, c]) {
      side.p.push(pos.getX(v), pos.getY(v), pos.getZ(v));
      side.n.push(nor.getX(v), nor.getY(v), nor.getZ(v));
    }
  }
  const make = (h: { p: number[]; n: number[] }): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(h.p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(h.n, 3));
    return g;
  };
  geo.dispose();
  return [make(top), make(bot)];
}

export function buildConcretion(): ConcretionBuild {
  const FREQ = 1.9, SALT = 17;
  const ball = weld(new THREE.IcosahedronGeometry(1, 3));
  bumpy(ball, 0.12, FREQ, SALT); // displace BEFORE splitting so the seam mates
  const [topGeo, botGeo] = splitByY(ball);
  // Albedo must clear the den photo's near-black water or the rock camouflages;
  // the faint emissive keeps the shadow side silhouetted under the dim ambient.
  const crust = std({ color: 0x4e6076, emissive: 0x10192a, roughness: 0.9, side: THREE.DoubleSide });
  const rim = std({ color: 0x74879c, roughness: 0.85 });
  const topG = grp(mesh(topGeo, crust)), botG = grp(mesh(botGeo, crust));
  for (let i = 0; i < 8; i++) {
    const th = 0.8 + i * 2.39996; // golden-angle spread
    const cy = (rnd(i, 3) - 0.5) * 1.5, sr = Math.sqrt(Math.max(0, 1 - cy * cy));
    const dir = new THREE.Vector3(Math.cos(th) * sr, cy, Math.sin(th) * sr);
    const surf = 1 + 0.12 * n3(dir.x * FREQ, dir.y * FREQ, dir.z * FREQ, SALT);
    const size = 0.12 + rnd(i, 5) * 0.08;
    const dome = mesh(new THREE.SphereGeometry(size, 24, 16), rim);
    dome.position.copy(dir).multiplyScalar(surf - size * 0.3);
    dome.scale.set(1, 1, 0.55);
    dome.lookAt(dir.x * 2, dir.y * 2, dir.z * 2);
    (cy >= 0 ? topG : botG).add(dome);
  }
  const ringM = new THREE.MeshBasicMaterial({
    color: DEEP.teal, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const seamRing = put(mesh(new THREE.TorusGeometry(1.04, 0.02, 8, 96), ringM), 0, 0, 0, Math.PI / 2);
  seamRing.visible = false;
  const group = grp(botG, topG, seamRing);

  let ringBase = 0;
  const build: ConcretionBuild = {
    group,
    setState(seam: number, cracks: number, split: number): void {
      const glowAmt = Math.max(0, Math.min(1, seam));
      const step = Math.max(0, Math.min(3, cracks));
      const open = Math.max(0, Math.min(1, split));
      ringBase = Math.min(1, glowAmt * 0.7 + step * 0.1 + open * 0.2);
      seamRing.visible = ringBase > 0.01;
      ringM.opacity = ringBase * 0.9;
      const gap = 0.008 + step * 0.015; // each crack parts the halves a hair more
      topG.position.y = gap + open * 0.9;
      botG.position.y = -gap - open * 0.25;
      topG.rotation.set(-1.1 * open, 0.02 * Math.sin(step * 3.3 + 1), 0.028 * Math.sin(step * 5.7));
      botG.rotation.set(0.35 * open, 0, -0.022 * Math.sin(step * 4.9 + 2));
    },
    update(t: number): void {
      if (ringBase > 0) ringM.opacity = ringBase * (0.75 + 0.2 * Math.sin(t * 2.7));
    },
  };
  build.setState(0, 0, 0);
  return build;
}
