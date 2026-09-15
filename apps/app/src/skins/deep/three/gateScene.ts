/**
 * The tide gate, in WebGL — the reveal's cinematic as an actual 3D scene.
 *
 * WHY THIS EXISTS. The CSS gate drew circles and scaled them. A scaled circle
 * is not perspective: every ring stays a perfect circle on the screen's plane,
 * they all foreshorten identically, and nothing is ever *behind* anything. The
 * eye reads that instantly as flat, however many of them there are, and no
 * amount of retiming fixes a missing dimension. Here the rings sit at real Z
 * along a tunnel, the camera flies down it, and the projection does the work:
 * near rings tower and clip out of frame, far ones stack into a vanishing
 * point, tilted ones read as ellipses, and depth fog dissolves the far end.
 *
 * EVERYTHING IS ADDITIVE AND UNLIT. This is light in water, not objects under
 * lamps: MeshBasicMaterial + AdditiveBlending + depthWrite false, so the whole
 * scene composites like a long exposure and there is no lighting pass, no
 * shadow map, and no sorting artefact to glitch on a phone GPU.
 *
 * NO POST-PROCESSING PYRAMID. UnrealBloomPass is three render targets and a
 * blur pyramid per frame, which is the wrong budget on a 2018 iPhone. The
 * glow is done the cheap way it is done in games of this age: every bright
 * thing carries a soft additive billboard behind it, so brightness blooms
 * because there is literally more light there. The scene DOES run one post
 * pass (stage.ts's `post` option) — chromatic aberration plus a rarity grade,
 * fused into a single shader rather than chained — because that one effect
 * cannot be faked in CSS; everything else premium (vignette, grain) is a free
 * DOM overlay instead. See stage.ts's PostUniforms doc for why it's one pass.
 *
 * THE PHASE TABLE IS TARGETS, NOT KEYFRAMES. Each phase names where the scene
 * should be — tunnel speed, ring brightness, core size, beam, camera roll —
 * and every frame eases the live values toward them. A phase change can
 * therefore never pop, which is what the DOM version had to spend a rule per
 * phase per element to guarantee.
 *
 * THE CAMERA HAS WEIGHT NOW, NOT JUST EASING. Three additions, layered on
 * the phase table rather than replacing it:
 *   · the dolly and roll ride a spring (spring.ts), not a critically-damped
 *     ease — a spring overshoots and corrects, which is what a real camera's
 *     mass does and a keyframed ease-to-a-stop never does;
 *   · ANTICIPATION is the same spring kicked backward the instant a big move
 *     is asked for, so it visibly dips before it commits — no separate
 *     anticipation keyframe to author or desync from a retimed move;
 *   · IMPACT gets a decaying trauma shake (trauma.ts) and, on a legendary
 *     only, a genuine hitstop — a few frames where dt is scaled toward zero,
 *     so the whole scene actually holds rather than merely slowing its own
 *     eases.
 */
import * as THREE from "three";
import { createStage, type Stage } from "./stage.ts";
import { Spring } from "./spring.ts";
import { decayTrauma, shakeAt } from "./trauma.ts";

export type GatePhase = "descend" | "charge" | "commit" | "hold" | "open" | "rise" | "card";

export interface GateOpts {
  /** The tier's colour, as the CSS side knows it. */
  color: string;
  /** Rings in the gate proper — the tier's own count. */
  rings: number;
  /** The prize's cutout, if it has one. */
  thumb?: string;
  /** Fallback colour for a prize with no cutout (a colourway). */
  swatch?: string;
  /** This 5★'s own signature (HatcheryRun.SIGNATURE), if it has one. */
  sig?: string;
  /** The context was lost mid-reveal — see StageOpts.onLost. */
  onLost?: () => void;
}

export interface GateHandle {
  setPhase(p: GatePhase): void;
  dispose(): void;
}

/** Before the tell lands. Matches NEUTRAL on the CSS side. */
const NEUTRAL = new THREE.Color("#cfe3f5");
const WATER = 0x04080f;

/* ---- canvas textures ------------------------------------------------------
   Generated rather than shipped: three gradients cost nothing to draw once and
   save three network requests and three files that could go missing. */

/**
 * The soft round light everything in here blooms with.
 *
 * 512, NOT 128. An orb running at the lens fills the frame, and a 128px
 * gradient stretched over 1200 device pixels is a visibly stepped, blocky
 * blob — which is most of what "it looks pixelated" was pointing at. At 512
 * it is one texture of 1 MB that every sprite in the scene shares.
 *
 * AND IT IS DITHERED. An eight-bit radial gradient across half a screen
 * banks into concentric bands — the eye is far better at spotting a step in a
 * smooth ramp than a step in detail. A single unit of noise per pixel breaks
 * the bands up completely and is invisible in itself.
 */
export function glowTexture(): THREE.Texture {
  const s = 512;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d")!;
  const mid = s / 2;

  // DIFFRACTION SPIKES, drawn BEFORE the radial falloff so the falloff still
  // governs the overall silhouette. This is the single biggest differentiator
  // between a "cheap" light and an "expensive" one: an expensive one has a
  // sharp hot core throwing a few bright spikes outward, not a uniformly soft
  // blob all the way to the centre. Six thin wedges, alternating long/short —
  // a hexagonal lens iris, not a perfect star, which is what real aperture
  // blades produce and a symmetric N-pointed star does not.
  g.save();
  g.translate(mid, mid);
  const SPIKES = 6;
  for (let i = 0; i < SPIKES; i++) {
    const len = i % 2 === 0 ? mid * 0.98 : mid * 0.62;
    const half = i % 2 === 0 ? 0.028 : 0.016;
    g.save();
    g.rotate((i / SPIKES) * Math.PI * 2);
    const grad = g.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, "rgba(255,255,255,0.9)");
    grad.addColorStop(0.35, "rgba(255,255,255,0.22)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(len, -len * half);
    g.lineTo(len, len * half);
    g.closePath();
    g.fill();
    g.restore();
  }
  g.restore();

  // the radial core, composited OVER the spikes with "lighter" so the centre
  // stays a clean hot point rather than showing the wedges' seams
  g.globalCompositeOperation = "lighter";
  const grad = g.createRadialGradient(mid, mid, 0, mid, mid, mid);
  // more stops than the falloff strictly needs: each one is a place the
  // interpolation is re-anchored, so the ramp stays smooth at this size
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.12, "rgba(255,255,255,0.92)");
  grad.addColorStop(0.28, "rgba(255,255,255,0.55)");
  grad.addColorStop(0.46, "rgba(255,255,255,0.24)");
  grad.addColorStop(0.68, "rgba(255,255,255,0.07)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  g.globalCompositeOperation = "source-over";

  const img = g.getImageData(0, 0, s, s);
  const px = img.data;
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] > 0 && px[i] < 255) px[i] = Math.max(0, Math.min(255, px[i] + ((Math.random() * 3) | 0) - 1));
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  return t;
}

/**
 * A tileable strip of brightness variation for a ring's circumference — the
 * thing that turns a torus into a "magic circle" rather than a hoop. Several
 * bright studs at irregular spacing (not evenly divided, which would read as
 * a gear) plus fine high-frequency shimmer, all built from SUMMED SINES AT
 * INTEGER MULTIPLES of the base frequency, which is what guarantees the
 * pattern tiles with no seam: every term completes a whole number of cycles
 * across the strip's width by construction, so wrapping it around a torus's
 * circumference (wrapS = RepeatWrapping) never shows a join.
 */
export function ringTexture(): THREE.Texture {
  const w = 1024;
  const h = 32;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  const img = g.createImageData(w, h);
  for (let x = 0; x < w; x++) {
    const u = (x / w) * Math.PI * 2;
    // TWO wide, soft bumps, not three sharp ones plus a fine shimmer. The
    // shimmer term (37 cycles around the ring) was the actual cause of the
    // complained-about "vibration": a dozen-plus of these rings overlap in
    // depth and move fast, and stacking several copies of a HIGH-frequency
    // periodic pattern in motion is a textbook moiré/beat-frequency setup —
    // it does not matter that any one ring looks fine standing still. Low
    // exponents (**3, not **10) widen each bump instead of pinching it into
    // a narrow spike, which is also just softer and rounder to look at —
    // the same direction as everywhere else this pass is headed.
    let v = 0.34 + 0.28 * Math.max(0, Math.sin(u * 2 + 0.4)) ** 3 + 0.2 * Math.max(0, Math.sin(u * 3 - 1.6)) ** 3;
    v = Math.max(0.1, Math.min(1, v));
    const b = Math.round(v * 255);
    // UNIFORM down the tube axis, deliberately: a torus's cross-section is a
    // full loop with no edge to fade toward — v=0 and v=1 are the same
    // point — so every row gets the same value rather than a fade that would
    // only make sense on a flat ribbon.
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = b;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  return t;
}

/** A soft vertical shaft, bright at the top and feathered at the edges. */
function beamTexture(): THREE.Texture {
  const w = 64;
  const h = 256;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  const across = g.createLinearGradient(0, 0, w, 0);
  across.addColorStop(0, "rgba(255,255,255,0)");
  across.addColorStop(0.5, "rgba(255,255,255,1)");
  across.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = across;
  g.fillRect(0, 0, w, h);
  const down = g.createLinearGradient(0, 0, 0, h);
  down.addColorStop(0, "rgba(0,0,0,0)");
  down.addColorStop(0.35, "rgba(0,0,0,0.35)");
  down.addColorStop(1, "rgba(0,0,0,1)");
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = down;
  g.fillRect(0, 0, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---- the phase table ---------------------------------------------------- */

interface Target {
  /** Tunnel travel, world units a second. */
  speed: number;
  /** Ring brightness, 0…1. */
  rings: number;
  /** Radius multiplier — the gate blows open at `open`. */
  spread: number;
  core: number;
  beam: number;
  /** Camera dolly along Z, relative to home. */
  dolly: number;
  /** Camera roll, radians — a lens has weight and banks into a move. */
  roll: number;
  /** Camera X/Y, off the lens axis — see the peek/dx/dy comment below. */
  dx: number;
  dy: number;
  fov: number;
  /** Marine snow / plankton streaming past. */
  motes: number;
}

/**
 * dx/dy — WHY THE CAMERA IS NOT ALWAYS DEAD CENTRE. Every tunnel ring sits at
 * x=0, y=0; a camera that never leaves x=0, y=0 either is aimed straight down
 * their shared axis for its entire life, and concentric circles seen straight
 * down their own axis project as concentric circles — a bullseye, not a
 * tunnel, however much fog and however many rings are in it. This is the same
 * failure the ×5 approach's camera had at a larger scale (orbTiming.ts calls
 * it "the picket fence") and the same fix: peek off the axis, do not stay
 * locked to it. Held per phase, not a continuous drift — a camera that never
 * stops nudging is the "nervous, not confident" tell this file's own header
 * already refuses for roll and dolly. OPEN is the one deliberate snap back to
 * dead centre: the frame finding true axis right as the gate blows open is
 * the payoff, the same beat every top-tier reveal spends its off-centre
 * approach earning.
 *
 * DOLLY, FOV AND dx/dy ARE ALL BIGGER THAN THE FIRST CUT OF THIS TABLE. That
 * first cut removed a flat CSS scale() that used to sit over the whole frame,
 * canvas included (deep.css's old .hx-cam push) — a technically-fake camera,
 * but a LOUD one: a uniform 12.5% zoom swing over literally everything on
 * screen. Deleting it without answering it with anything of comparable size
 * left the real, correct, perspective-driven camera visibly under-powered —
 * "boring," because the fake push had been carrying most of the felt motion
 * and the real dolly alone was not yet standing in for it. The fix is not to
 * bring the fake push back; it is to make the real camera hit as hard as the
 * fake one did, honestly — a bigger dolly, a wider FOV punch at the open, and
 * a peek with enough throw to actually read on a phone held at arm's length.
 */
const TARGETS: Record<GatePhase, Target> = {
  // falling: everything streams, nothing has formed yet
  descend: { speed: 34, rings: 0.05, spread: 1, core: 0, beam: 0, dolly: 0, roll: 0.16, dx: 1.1, dy: -0.3, fov: 74, motes: 1 },
  // the gate forms ahead and we fly at it
  charge: { speed: 15, rings: 1, spread: 1, core: 0.45, beam: 0, dolly: -1.8, roll: -0.08, dx: 1.5, dy: -0.1, fov: 66, motes: 0.7 },
  // the colour arrives on a front; the lens lurches
  commit: { speed: 26, rings: 1, spread: 1.05, core: 1, beam: 0, dolly: -3.4, roll: 0.1, dx: 1.0, dy: 0.15, fov: 74, motes: 0.5 },
  // the held silence: the tunnel nearly stops and the core breathes
  hold: { speed: 1.6, rings: 0.9, spread: 1, core: 1.15, beam: 0, dolly: -3.0, roll: 0, dx: 0.9, dy: 0.2, fov: 62, motes: 0.25 },
  // the gate blows open and the shaft comes down — and the frame finds centre
  open: { speed: 6, rings: 1, spread: 1.9, core: 1.7, beam: 1, dolly: -5.2, roll: 0.06, dx: 0, dy: 0, fov: 86, motes: 0.6 },
  // the prize rises; the lens pulls back to let it read, dead centre
  rise: { speed: 3, rings: 0.45, spread: 2.2, core: 0.85, beam: 0.8, dolly: 1.0, roll: 0, dx: 0, dy: 0, fov: 58, motes: 0.35 },
  card: { speed: 2, rings: 0.16, spread: 2.4, core: 0.4, beam: 0.35, dolly: 2.8, roll: 0, dx: 0, dy: 0, fov: 58, motes: 0.2 },
};

/** Critically damped approach — no overshoot, frame-rate independent. */
const ease = (cur: number, to: number, k: number, dt: number): number =>
  cur + (to - cur) * (1 - Math.exp(-k * dt));

/** How far down the tunnel rings live, and where they recycle to. */
const FAR = -54;
const NEAR = 6;
const TUNNEL = 26;

export function createGate(host: HTMLElement, opts: GateOpts): GateHandle | null {
  const stage: Stage | null = createStage(host, {
    unlit: true,
    snow: false,
    fogDensity: 0.032,
    fov: 66,
    fps: 60,
    dpr: 3,
    post: true,
    onLost: opts.onLost,
  });
  if (!stage) return null;
  // how big a deal this pull is: three=0, four=1, five=2 — the streak, the
  // shake and the hitstop all scale off this rather than a fresh prop
  const weight = opts.rings >= 7 ? 2 : opts.rings >= 5 ? 1 : 0;

  const { scene, camera } = stage;
  scene.background = null;
  const tier = new THREE.Color(opts.color);
  const glow = glowTexture();
  // ONE ring texture, shared by every torus in this scene: irregular studs
  // and fine shimmer around the circumference, the thing that turns a hoop
  // into a magic circle instead of a wireframe silhouette. Materials still
  // stay per-group (tunnel vs gate) so their opacity/colour tell can differ,
  // but they all sample the same 1024x32 canvas — one generation, not four.
  const rings = ringTexture();

  /* the tunnel — the whole reason this is 3D at all */
  const ringMat = new THREE.MeshBasicMaterial({
    map: rings,
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });
  // 160 segments, not 96: a near ring spans the frame, and at 96 its
  // silhouette is a visible polygon rather than a circle
  const ringGeo = new THREE.TorusGeometry(1, 0.012, 8, 160);
  const tunnel: THREE.Mesh[] = [];
  for (let i = 0; i < TUNNEL; i++) {
    const m = new THREE.Mesh(ringGeo, ringMat);
    m.position.z = FAR + (i * (NEAR - FAR)) / TUNNEL;
    // A little scatter in radius and tilt is the difference between a tunnel
    // and a stack of identical hoops: off-axis rings project as ellipses, and
    // that is what the eye actually reads depth from. The Z scatter ALSO
    // phase-shifts the shared stud texture ring to ring — a texture fixed to
    // rotated local UVs shows its pattern at a different world angle purely
    // from the mesh's own transform, with no second texture needed.
    const r = 2.1 + ((i * 0.6180339887) % 1) * 1.5;
    m.scale.setScalar(r);
    m.rotation.x = (((i * 0.7548776662) % 1) - 0.5) * 0.28;
    m.rotation.y = (((i * 0.5698402909) % 1) - 0.5) * 0.28;
    m.rotation.z = ((i * 0.4142135624) % 1) * Math.PI * 2;
    m.userData.r = r;
    scene.add(m);
    tunnel.push(m);
  }

  /* the gate proper — the tier's own rings, held at the vanishing point */
  const gateMat = new THREE.MeshBasicMaterial({
    map: rings,
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const gateGeo = new THREE.TorusGeometry(1, 0.022, 10, 200);
  const gate: THREE.Mesh[] = [];
  const n = Math.max(2, opts.rings);
  for (let i = 0; i < n; i++) {
    const m = new THREE.Mesh(gateGeo, gateMat);
    const r = 0.75 + (i * 2.3) / (n - 1);
    m.position.z = -9 - i * 0.35;
    m.rotation.z = ((i * 0.5698402909) % 1) * Math.PI * 2;
    m.scale.setScalar(r);
    m.userData.r = r;
    m.userData.spin = (i % 2 ? 1 : -1) * (0.05 + i * 0.012);
    scene.add(m);
    gate.push(m);
  }

  /* the core, and its bloom */
  const coreMat = new THREE.SpriteMaterial({
    map: glow,
    color: NEUTRAL.clone(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const core = new THREE.Sprite(coreMat);
  core.position.z = -9;
  scene.add(core);
  const haloMat = coreMat.clone();
  haloMat.opacity = 0;
  const halo = new THREE.Sprite(haloMat);
  halo.position.z = -9.4;
  scene.add(halo);

  /* plankton streaming past — the sense of speed at the edges of the eye */
  const MOTES = 420;
  const pos = new Float32Array(MOTES * 3);
  for (let i = 0; i < MOTES; i++) {
    const a = ((i * 0.6180339887) % 1) * Math.PI * 2;
    const rad = 1.2 + ((i * 0.7548776662) % 1) * 7;
    pos[i * 3] = Math.cos(a) * rad;
    pos[i * 3 + 1] = Math.sin(a) * rad;
    pos[i * 3 + 2] = FAR + ((i * 0.5698402909) % 1) * (NEAR - FAR);
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const moteMat = new THREE.PointsMaterial({
    map: glow,
    color: 0xdcebf2,
    size: 0.12,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.8,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  scene.add(motes);

  /* the shaft of light from the surface */
  const beamMat = new THREE.MeshBasicMaterial({
    map: beamTexture(),
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 26), beamMat);
  beam.position.set(0, 9, -9);
  scene.add(beam);

  /* the prize, rising out of the depth */
  let prize: THREE.Sprite | null = null;
  const prizeMat = new THREE.SpriteMaterial({
    color: opts.thumb ? 0xffffff : new THREE.Color(opts.swatch ?? opts.color),
    transparent: true,
    opacity: 0,
    depthWrite: false,
    fog: false,
  });
  if (opts.thumb) {
    new THREE.TextureLoader().load(opts.thumb, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      prizeMat.map = tex;
      prizeMat.needsUpdate = true;
    });
  } else {
    prizeMat.map = glow;
  }
  prize = new THREE.Sprite(prizeMat);
  prize.scale.setScalar(2.2);
  prize.position.set(0, -1.2, -9);
  scene.add(prize);
  const prizeGlowMat = new THREE.SpriteMaterial({
    map: glow,
    color: tier,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const prizeGlow = new THREE.Sprite(prizeGlowMat);
  prizeGlow.scale.setScalar(5);
  scene.add(prizeGlow);

  /* ---- the signature ------------------------------------------------------
     Every 5★ gets its own gate. In 3D these are not nine flat overlays but
     nine objects IN the tunnel, so each one owns depth: the coronet descends
     through Z, the ripples lie flat on a plane and are seen at an angle, the
     eclipse actually occludes the core. They live from the held silence on. */
  const sigGroup = new THREE.Group();
  sigGroup.position.z = -9;
  sigGroup.visible = false;
  scene.add(sigGroup);
  const sigMat = new THREE.MeshBasicMaterial({
    color: tier,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  let sigTick: (t: number, k: number) => void = () => {};

  const ringOf = (r: number, tube = 0.03) =>
    new THREE.Mesh(new THREE.TorusGeometry(r, tube, 10, 180), sigMat);

  switch (opts.sig) {
    case "coronet": {
      // a band of light falls through the tunnel and settles as a halo
      const band = ringOf(1.5, 0.06);
      sigGroup.add(band);
      sigTick = (_t, k) => {
        band.position.y = 8 * (1 - Math.min(1, k * 1.6));
        band.rotation.x = 1.2 * (1 - Math.min(1, k * 1.6));
        band.rotation.z += 0.004;
      };
      break;
    }
    case "pulse": {
      // sound rings leaving the core, on the beat
      const rs = [ringOf(0.9), ringOf(0.9), ringOf(0.9)];
      rs.forEach((r) => sigGroup.add(r));
      sigTick = (t) =>
        rs.forEach((r, i) => {
          const p = ((t * 1.3 + i / rs.length) % 1);
          r.scale.setScalar(0.5 + p * 3.4);
          r.position.z = p * 5;
        });
      break;
    }
    case "spotlight": {
      // a hard stage cone; the tunnel behind it goes dark
      const cone = new THREE.Mesh(new THREE.ConeGeometry(3, 14, 40, 1, true), sigMat);
      cone.position.y = 7;
      cone.rotation.x = Math.PI;
      sigGroup.add(cone);
      sigTick = (_t, k) => {
        cone.scale.set(0.5 + k * 0.6, 1, 0.5 + k * 0.6);
      };
      break;
    }
    case "compass": {
      // an eight-point rose, turning in the plane of the gate
      const rose = new THREE.Group();
      for (let i = 0; i < 8; i++) {
        const spoke = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 5.4), sigMat);
        spoke.rotation.z = (i * Math.PI) / 4;
        rose.add(spoke);
      }
      rose.add(ringOf(2.1, 0.02));
      sigGroup.add(rose);
      sigTick = (t) => {
        rose.rotation.z = t * 0.16;
      };
      break;
    }
    case "sunbloom": {
      // a warm disc rising behind the gate
      const sun = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: glow, color: tier, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      sun.position.z = -3;
      sigGroup.add(sun);
      sigTick = (_t, k) => {
        const m = sun.material as THREE.SpriteMaterial;
        m.opacity = sigMat.opacity * 0.8;
        sun.scale.setScalar(4 + k * 6);
        sun.position.y = -5 + Math.min(1, k * 1.4) * 5;
      };
      break;
    }
    case "flare": {
      // two lens streaks crossing the frame
      const a1 = new THREE.Mesh(new THREE.PlaneGeometry(22, 0.11), sigMat);
      const a2 = new THREE.Mesh(new THREE.PlaneGeometry(22, 0.07), sigMat);
      a1.position.z = 2;
      a2.position.z = 2.4;
      sigGroup.add(a1, a2);
      sigTick = (t) => {
        a1.position.y = Math.sin(t * 1.1) * 1.6;
        a2.position.y = Math.sin(t * 1.1 + 1.9) * 1.6;
        a1.rotation.z = 0.06;
        a2.rotation.z = -0.05;
      };
      break;
    }
    case "eclipse": {
      // a dark body that really occludes, with a burning rim
      const body = new THREE.Mesh(
        new THREE.SphereGeometry(1.25, 32, 24),
        new THREE.MeshBasicMaterial({ color: WATER, transparent: true, opacity: 0, depthWrite: true }),
      );
      const rim = ringOf(1.3, 0.05);
      sigGroup.add(body, rim);
      sigTick = (t, k) => {
        (body.material as THREE.MeshBasicMaterial).opacity = Math.min(1, k * 2);
        const b = 1 + Math.sin(t * 2.1) * 0.04;
        body.scale.setScalar(b);
        rim.scale.setScalar(b);
      };
      break;
    }
    case "bloom": {
      // petals opening outward
      const petals: THREE.Mesh[] = [];
      for (let i = 0; i < 5; i++) {
        const petal = new THREE.Mesh(new THREE.CircleGeometry(1.1, 24, 0, Math.PI / 2.2), sigMat);
        petal.rotation.z = (i * Math.PI * 2) / 5;
        petals.push(petal);
        sigGroup.add(petal);
      }
      sigTick = (t) =>
        petals.forEach((p, i) => {
          const k2 = (t * 0.5 + i / petals.length) % 1;
          p.scale.setScalar(0.4 + k2 * 2.6);
        });
      break;
    }
    case "ripple": {
      // rings lying FLAT on the water and seen at an angle — the one signature
      // that must not look like the gate, and in 3D it simply is not one
      const rs = [ringOf(1, 0.025), ringOf(1, 0.025), ringOf(1, 0.025), ringOf(1, 0.025)];
      rs.forEach((r) => {
        r.rotation.x = Math.PI / 2 - 0.18;
        sigGroup.add(r);
      });
      sigGroup.position.y = -1.8;
      sigTick = (t) =>
        rs.forEach((r, i) => {
          const p = (t * 0.55 + i / rs.length) % 1;
          r.scale.setScalar(0.3 + p * 4.4);
        });
      break;
    }
    default:
      break;
  }

  /* the shockwave that carries the colour */
  const shockMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shock = new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 10, 200), shockMat);
  shock.position.z = -9;
  shock.visible = false;
  scene.add(shock);

  /* the anamorphic streak — a thin horizontal shaft crossing the core, the
     single highest-leverage "cinema, not screensaver" tell the research
     turned up. Reserved for four-star and up: overusing a lens artefact this
     recognisable on every common pull is what makes it read as a filter
     rather than a camera. Reuses the vertical beam's own texture rotated 90°,
     so it costs nothing new to load. */
  const streakMat = new THREE.MeshBasicMaterial({
    map: beamTexture(),
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  // (22, 0.5) is ALREADY the horizontal shape - 22 wide along local X, 0.5
  // tall along local Y - so it needs no rotation. A 90deg rotation.z would
  // swap those and put it right on top of the existing VERTICAL beam.
  const streak = new THREE.Mesh(new THREE.PlaneGeometry(22, 0.5), streakMat);
  streak.position.z = -8.6;
  scene.add(streak);

  /* ---- the loop ---------------------------------------------------------- */

  const homeZ = 6;
  camera.position.set(0, 0, homeZ);
  camera.lookAt(0, 0, -9);

  let phase: GatePhase = "descend";
  let lit = false;
  let shockT = -1;
  let sigK = 0;
  let trauma = 0;
  // 0 outside a hitstop; while >0 it counts DOWN in scene-seconds and dt is
  // scaled toward near-zero, which freezes everything driven by this loop —
  // camera, gate, rings, prize — in the one motion true hitstop needs
  let hitstop = 0;
  const cur: Target = { ...TARGETS.descend };
  const dolly = new Spring(0);
  const roll = new Spring(0);
  // the off-axis peek (TARGETS' dx/dy) — sprung like dolly/roll rather than
  // eased, so the snap back to centre at "open" has the same hand-placed
  // overshoot weight as everything else the camera does
  const peekX = new Spring(0);
  const peekY = new Spring(0);
  // the gate's own OWN spring: when it blows open it should overshoot a
  // touch wide and settle back, not walk straight to its target. Squash-
  // and-stretch on the thing the camera is actually looking at is the
  // single biggest lever for "bouncy" over "vibrating" — a flat, no-
  // overshoot ease on every ring is itself part of what read as mechanical.
  const spread = new Spring(1);

  stage.start((rawT, rawDt) => {
    // THE HITSTOP. A held frame is dt scaled toward zero for a handful of
    // real seconds of hitstop time, not a single skipped frame — at 60fps a
    // one-frame hold is 16ms and unfelt; three or four held FEELS held.
    const dt = hitstop > 0 ? rawDt * 0.04 : rawDt;
    const t = rawT;
    if (hitstop > 0) hitstop = Math.max(0, hitstop - rawDt);
    trauma = decayTrauma(trauma, dt);

    const to = TARGETS[phase];
    // the tunnel's own speed reacts fastest; the lens is heavier than the water
    cur.speed = ease(cur.speed, to.speed, 3.4, dt);
    cur.rings = ease(cur.rings, to.rings, 5, dt);
    cur.spread = spread.update(to.spread, dt, 85, 11);
    cur.core = ease(cur.core, to.core, 4.5, dt);
    cur.beam = ease(cur.beam, to.beam, 5, dt);
    dolly.update(to.dolly, dt, 70, 11);
    roll.update(to.roll, dt, 60, 10);
    peekX.update(to.dx, dt, 55, 10);
    peekY.update(to.dy, dt, 55, 10);
    cur.dolly = dolly.value;
    cur.roll = roll.value;
    cur.fov = ease(cur.fov, to.fov, 2.4, dt);
    cur.motes = ease(cur.motes, to.motes, 3, dt);

    // travel
    for (const m of tunnel) {
      m.position.z += cur.speed * dt;
      if (m.position.z > NEAR) m.position.z = FAR;
      m.rotation.z += dt * 0.15;
    }
    ringMat.opacity = 0.5 * cur.rings + 0.06;

    // the gate breathes, spins slowly, and blows open
    for (const m of gate) {
      m.scale.setScalar((m.userData.r as number) * cur.spread);
      m.rotation.z += (m.userData.spin as number) * dt;
    }
    gateMat.opacity = 0.9 * cur.rings;

    const pulse = phase === "hold" ? 1 + Math.sin(t * 4.2) * 0.07 : 1;
    core.scale.setScalar(2.6 * cur.core * pulse);
    coreMat.opacity = Math.min(1, cur.core);
    halo.scale.setScalar(7.5 * cur.core * pulse);
    haloMat.opacity = 0.34 * cur.core;

    // plankton stream with the tunnel and fade out when the water calms
    motes.position.z = (motes.position.z + cur.speed * dt * 0.85) % (NEAR - FAR);
    moteMat.opacity = 0.8 * cur.motes;

    beamMat.opacity = cur.beam * 0.9;
    beam.scale.set(1, 1, 1);
    beam.position.y = 9 - 4 * cur.beam;

    // the streak flares with the core and fades a little faster — a lens
    // artefact should feel like it is reacting to the light, not glued to it
    if (weight > 0) {
      const streakOn = phase === "open" || phase === "rise";
      const streakTo = streakOn ? (weight === 2 ? 1 : 0.6) : 0;
      streakMat.opacity = ease(streakMat.opacity, streakTo, 6, dt);
      streak.scale.set(1 + 0.4 * Math.sin(t * 5.3), 1, 1);
    }

    // the shockwave: fired once, on the colour turn
    if (shockT >= 0) {
      shockT += dt;
      const k = Math.min(1, shockT / 0.62);
      shock.visible = k < 1;
      shock.scale.setScalar(0.4 + k * 13);
      shockMat.opacity = (1 - k) * 0.9;
      if (k >= 1) shockT = -1;
    }

    // the prize rises up the shaft and settles at the gate's mouth
    if (prize) {
      const up = phase === "rise" || phase === "card";
      const y = up ? 0 : -1.6;
      prize.position.y = ease(prize.position.y, y, 2.4, dt);
      prize.position.z = ease(prize.position.z, up ? -6.4 : -9, 2, dt);
      prizeMat.opacity = ease(prizeMat.opacity, up ? 1 : 0, 3.4, dt);
      prize.scale.setScalar(ease(prize.scale.x, up ? 3.1 : 2.2, 2.4, dt));
      prizeGlow.position.copy(prize.position);
      prizeGlow.scale.setScalar(prize.scale.x * 1.9);
      prizeGlowMat.opacity = prizeMat.opacity * 0.55;
    }

    // the signature, from the held silence on
    const sigOn = phase === "hold" || phase === "open" || phase === "rise" || phase === "card";
    sigK = ease(sigK, sigOn ? 1 : 0, 2.6, dt);
    sigGroup.visible = sigK > 0.01;
    if (sigGroup.visible) {
      sigMat.opacity = sigK * 0.85;
      sigTick(t, sigK);
    }

    // the lens. NO IDLE SWAY. A camera that is always faintly moving on some
    // axis has no true rest state, and a moving hold read as nervous rather
    // than confident — the fix is stillness, broken only by the shake an
    // actual impact earns and by the phase table's own moves (dolly, roll,
    // and now the phase-held dx/dy peek — a discrete authored position, not a
    // continuous wobble, so it never becomes the same tell it replaces).
    const shake = shakeAt(trauma, t);
    camera.position.z = homeZ + cur.dolly;
    camera.rotation.z = cur.roll + shake.roll;
    camera.position.x = peekX.value + shake.x;
    camera.position.y = peekY.value + shake.y;
    if (camera instanceof THREE.PerspectiveCamera && Math.abs(camera.fov - cur.fov) > 0.01) {
      camera.fov = cur.fov;
      camera.updateProjectionMatrix();
    }

    // THE ONE POST PASS. Aberration stays near the floor at rest and rides
    // the same trauma the shake does, so the two impact cues land on the
    // same frame instead of two independently-tuned pulses drifting apart.
    // The grade is the tier colour, mixed in once lit and a little harder
    // while trauma is still hot.
    if (stage.post) {
      stage.post.aberration.value = 0.006 + trauma * 0.05;
      stage.post.gradeAmount.value = lit ? 0.35 + trauma * 0.4 : 0;
      if (lit) stage.post.grade.value.copy(tier);
    }
  });

  return {
    setPhase(p) {
      if (p === phase) return;
      phase = p;

      // ANTICIPATION. The dolly's own spring, kicked the WRONG way the
      // instant a big move is asked for — the spring's dynamics do the
      // "dips back, then commits" shape on their own, so this never drifts
      // out of sync with however the move itself gets retimed later.
      // scaled up alongside TARGETS' bigger dolly distances, so the kick's
      // overshoot stays proportionate to how far the spring is now travelling
      if (p === "commit") dolly.kick(4.6);
      if (p === "open") dolly.kick(6.5 + weight * 2.2);

      // IMPACT. A trauma bump on the turn and a bigger one on the break,
      // scaled by how big a deal this pull is; only a legendary's break
      // earns a genuine hitstop — spending it on every four-star would wear
      // it out fast enough to feel like a tic instead of a hit.
      if (p === "commit") trauma = Math.max(trauma, 0.28 + weight * 0.1);
      if (p === "open") {
        trauma = Math.max(trauma, 0.5 + weight * 0.25);
        if (weight === 2) hitstop = 0.085;
      }

      // THE COLOUR COMMITS ONCE. Everything that carries the tell changes in
      // the same frame and never changes again — there is no beat where the
      // gate is gold and settles to purple.
      if (!lit && (p === "commit" || p === "hold" || p === "open" || p === "rise" || p === "card")) {
        lit = true;
        ringMat.color.copy(tier);
        gateMat.color.copy(tier);
        coreMat.color.lerpColors(tier, new THREE.Color(0xffffff), 0.45);
        haloMat.color.copy(tier);
        beamMat.color.lerpColors(tier, new THREE.Color(0xffffff), 0.6);
        streakMat.color.lerpColors(tier, new THREE.Color(0xffffff), 0.55);
        if (scene.fog) (scene.fog as THREE.FogExp2).color.setHex(WATER);
        shockT = 0;
        shockMat.color.lerpColors(tier, new THREE.Color(0xffffff), 0.5);
      }
    },
    dispose: () => stage.dispose(),
  };
}
