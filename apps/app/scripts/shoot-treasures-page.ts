/**
 * The treasure shoot, browser half — run by scripts/shoot-treasures.mjs.
 *
 * The den already owns a photo studio: three/treasureMesh.ts has real geometry
 * and materials for all 24 honors, and stage.ts has the underwater rig they are
 * lit by. This page re-lights them on a transparent backdrop and hands back a
 * webp, so the shipped stills are re-shot FROM the meshes instead of upscaled.
 *
 * Not part of the app bundle: vite only serves shoot-treasures.html in dev, and
 * `npm run build` emits index.html alone.
 */
import * as THREE from "three";
import { buildTreasure } from "../src/skins/deep/three/treasureMesh.ts";
import { DEEP } from "../src/skins/deep/three/stage.ts";

/** Breathing room around the fitted piece — enough that a halo excluded from
 *  the fit (see tightBox) fades out rather than meeting a hard frame edge. */
const MARGIN = 0.14;
/** A three-quarter turn — the angle the shot photographs read at. */
const YAW = 0.5;

export interface ShotSpec {
  artId: string;
  /** Long-edge pixels; the short edge follows the piece's own proportions. */
  long: number;
  quality: number;
}

/**
 * createStage's rig, rebalanced for a cut-out.
 *
 * On the live stage the teal and violet rims run hot (14 and 10) because they
 * ARE the water — every scene they light is already sitting in it. A still has
 * to survive being composited back onto that water, so running them that hot
 * here would tint the nacre teal and then tint it again at display time; a
 * pearl came out mint green. The rims stay, as rims: enough to keep the skin's
 * palette on the edges, not enough to decide the material's colour. The fog and
 * marine snow are dropped outright — both would haze the alpha.
 */
function rig(scene: THREE.Scene): void {
  scene.add(new THREE.AmbientLight(0x8fa0b4, 1.2));
  const key = new THREE.DirectionalLight(0xffffff, 3);
  key.position.set(1.5, 6, 3);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xbfe0ea, 1);
  fill.position.set(-2, 1, 4);
  scene.add(fill);
  const teal = new THREE.PointLight(DEEP.teal, 4, 18, 1.8);
  teal.position.set(-4, 1.2, 2.5);
  scene.add(teal);
  const violet = new THREE.PointLight(DEEP.violet, 3, 18, 1.8);
  violet.position.set(4.2, -0.6, 1.6);
  scene.add(violet);
}

/**
 * The turned piece's true extent.
 *
 * NOT Box3.setFromObject: that transforms each geometry's AABB and bounds the
 * result, so a rotated sphere is measured as its rotated CUBE — at YAW=0.5 that
 * over-reported a pearl's width by 44% and framed it with dead margin. Walking
 * the actual vertices is exact for any rotation, and 24 pieces of a few thousand
 * verts each costs nothing in a one-shot script.
 */
function tightBox(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3().makeEmpty();
  const v = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    // Sprites and point clouds are the halos and the ember motes — decoration
    // that is SUPPOSED to bleed past the object. The Pearl of the Deep's halo
    // is a sprite scaled 2.3 against a 1.2-wide pearl, so letting it vote left
    // the pearl at half frame and spent 162KB encoding a faint gradient. They
    // still render; they just do not get to decide where the edges are.
    if ((o as THREE.Sprite).isSprite || (o as THREE.Points).isPoints) return;
    const m = o as THREE.Mesh;
    const pos = m.geometry?.getAttribute?.("position") as THREE.BufferAttribute | undefined;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    }
  });
  return box;
}

/**
 * Shoot one treasure and return a webp data URL.
 *
 * The frame is derived from the piece's own bounding box after it is turned, so
 * the strand comes out tall and a pearl square — matching what the CSS already
 * assumes (`object-fit: contain` against a 1:1.45 slot) without a per-piece
 * table of sizes to keep in sync.
 */
export function shoot({ artId, long, quality }: ShotSpec): { url: string; w: number; h: number } {
  const built = buildTreasure(artId);
  built.update?.(0);
  built.group.rotation.y = YAW;
  built.group.updateMatrixWorld(true);

  const box = tightBox(built.group);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  // Proportions come from the turned silhouette; depth never widens the frame.
  const aspect = Math.max(0.25, Math.min(4, size.x / Math.max(1e-6, size.y)));
  const w = aspect >= 1 ? long : Math.round(long * aspect);
  const h = aspect >= 1 ? Math.round(long / aspect) : long;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;

  const scene = new THREE.Scene();
  rig(scene);
  built.group.position.sub(center); // centre the piece on the origin
  scene.add(built.group);

  // Orthographic: a still has no reason to add perspective distortion, and it
  // makes the fit exact rather than a solve against the frustum's near plane.
  const halfH = (size.y / 2) * (1 + MARGIN);
  const halfW = (size.x / 2) * (1 + MARGIN);
  const camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 100);
  camera.position.set(0, 0, Math.max(size.z, 1) * 4);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();

  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL("image/webp", quality);
  renderer.dispose();
  return { url, w, h };
}

declare global {
  interface Window {
    shoot: typeof shoot;
  }
}
window.shoot = shoot;
