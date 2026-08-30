/**
 * The Deep's WebGL stage — one tiny harness shared by the hero, the ceremony
 * and the treasure viewer, so every scene gets the same underwater light and
 * the same discipline:
 *
 *   · 30fps cap, paused when the tab is hidden or the canvas leaves the view
 *   · devicePixelRatio capped at 2 (iPhone XS is a 2018 GPU)
 *   · prefers-reduced-motion renders stills instead of looping
 *   · full disposal on unmount — geometries, materials, the GL context
 *   · returns null when WebGL is unavailable → callers fall back to the SVG
 *
 * The water is three lights and a fog: a cool key from the surface, a teal rim
 * and a violet rim from the sides (the skin's bioluminescent palette), plus
 * drifting marine-snow points. Scenes add their objects on top.
 */
import * as THREE from "three";

export const DEEP = {
  water: 0x04080f,
  teal: 0x3fe0c8,
  violet: 0x8b7cf0,
  foam: 0xdcebf2,
  vinyl: 0x23272d,
  gold: 0xe2b256,
} as const;

/** Frames to watch before deciding the device cannot hold the pixel ratio. */
const PROBE_FRAMES = 24;

export interface StageOpts {
  /** Skip the object light rig. An additive tunnel is entirely unlit, and
   *  three point lights it never samples are three uniforms per draw call. */
  unlit?: boolean;
  /** Fog density; 0 turns depth haze off. The default suits one hero object
   *  at ~6 units, not a tunnel that runs to 40. */
  fogDensity?: number;
  /** Vertical field of view. 38 frames an object; a tunnel wants far wider,
   *  because the sense of speed IS the peripheral rate of travel. */
  fov?: number;
  /**
   * Frames a second. 30 is right for scenery that idles for minutes; a
   * three-second cinematic that plays a few times a day is the one place in
   * this app worth 60, and at 30 a camera move of this speed strobes.
   */
  fps?: number;
  /**
   * Device pixel ratio ceiling. 2 loses real sharpness on a 3x iPhone — a
   * radial glow filling the frame is exactly the content that shows it. The
   * loop measures itself and drops back to 2 if it cannot hold the rate, so
   * asking for 3 costs nothing on a device that cannot pay for it.
   */
  dpr?: number;
  /** Flat-on projection — screen fractions map linearly to world units, so the
   *  den can place objects at the same coordinates as its DOM hit targets. */
  ortho?: boolean;
  /** World height the ortho frustum spans (width follows the aspect). */
  frustumH?: number;
  /** Depth haze — right for a single hero object, wrong for a spread-out
   *  shelf where it would just darken the ends. */
  fog?: boolean;
  snow?: boolean;
}

export interface Stage {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  /** Current world extent of the viewport (ortho stages place against this). */
  world: () => { w: number; h: number };
  /** Begin the loop (or render one still under reduced motion). */
  start(update?: (t: number, dt: number) => void): void;
  /** Render a single frame now (used after imperative scene changes). */
  renderOnce(): void;
  dispose(): void;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Marine snow — a slow drift of points, shared by every scene. */
function addSnow(scene: THREE.Scene): (t: number) => void {
  const N = 90;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = ((i * 0.7548776662) % 1) * 12 - 6;
    pos[i * 3 + 1] = ((i * 0.5698402909) % 1) * 8 - 3;
    pos[i * 3 + 2] = ((i * 0.3183098861) % 1) * 6 - 4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: DEEP.foam,
    size: 0.025,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  scene.add(points);
  return (t) => {
    points.position.y = -((t * 0.02) % 8);
    points.rotation.y = t * 0.008;
  };
}

/**
 * Create a stage inside `host` (fills it; transparent over the CSS
 * atmosphere). Returns null if a GL context can't be had.
 */
export function createStage(host: HTMLElement, opts: StageOpts = {}): Stage | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "low-power",
    });
  } catch {
    return null;
  }
  const dprCap = opts.dpr ?? 2;
  let dpr = Math.min(window.devicePixelRatio || 1, dprCap);
  renderer.setPixelRatio(dpr);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  const canvas = renderer.domElement;
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  if (opts.fog !== false) scene.fog = new THREE.FogExp2(DEEP.water, opts.fogDensity ?? 0.16);

  const frustumH = opts.frustumH ?? 10;
  const camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = opts.ortho
    ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100)
    : new THREE.PerspectiveCamera(opts.fov ?? 38, 1, 0.1, 120);
  camera.position.set(0, opts.ortho ? 0 : 0.4, opts.ortho ? 20 : 6);
  camera.lookAt(0, 0, 0);
  let worldW = frustumH;
  let worldH = frustumH;

  // The underwater light rig. Skipped entirely for an additive scene.
  if (!opts.unlit) {
    scene.add(new THREE.AmbientLight(DEEP.water, 2.2));
    const key = new THREE.DirectionalLight(0xbfe0ea, 2.4);
    key.position.set(1.5, 6, 3);
    scene.add(key);
    const teal = new THREE.PointLight(DEEP.teal, 14, 18, 1.8);
    teal.position.set(-4, 1.2, 2.5);
    scene.add(teal);
    const violet = new THREE.PointLight(DEEP.violet, 10, 18, 1.8);
    violet.position.set(4.2, -0.6, 1.6);
    scene.add(violet);
  }

  const snow = opts.snow === false ? () => {} : addSnow(scene);

  const size = () => {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    const aspect = w / h;
    if (camera instanceof THREE.OrthographicCamera) {
      worldH = frustumH;
      worldW = frustumH * aspect;
      camera.left = -worldW / 2;
      camera.right = worldW / 2;
      camera.top = worldH / 2;
      camera.bottom = -worldH / 2;
    } else {
      camera.aspect = aspect;
    }
    camera.updateProjectionMatrix();
  };
  size();
  const ro = new ResizeObserver(size);
  ro.observe(host);

  let raf = 0;
  let running = false;
  let visible = true;
  let onscreen = true;
  let last = 0;
  let userUpdate: ((t: number, dt: number) => void) | undefined;
  const t0 = performance.now();

  const frameMs = 1000 / (opts.fps ?? 30);
  // ADAPTIVE RESOLUTION. Asking for 3x is only worth it if the device can
  // actually hold the frame rate at 3x; if it cannot, a sharp slideshow is
  // worse than a soft animation. So the first two dozen frames are measured,
  // and a device that misses the budget drops to 2x once and never again.
  let probed = 0;
  let probeSum = 0;
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (now - last < frameMs) return;
    const dt = Math.min(now - last, 100) / 1000;
    const wasLast = last;
    last = now;
    const t = (now - t0) / 1000;
    snow(t);
    userUpdate?.(t, dt);
    renderer.render(scene, camera);
    if (probed < PROBE_FRAMES && wasLast > 0) {
      probeSum += now - wasLast;
      if (++probed === PROBE_FRAMES && probeSum / PROBE_FRAMES > frameMs * 1.6 && dpr > 2) {
        dpr = 2;
        renderer.setPixelRatio(dpr);
        size();
      }
    }
  };

  const play = () => {
    if (!running || !visible || !onscreen || raf) return;
    last = 0;
    raf = requestAnimationFrame(frame);
  };
  const pause = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const onVis = () => {
    visible = document.visibilityState === "visible";
    visible ? play() : pause();
  };
  document.addEventListener("visibilitychange", onVis);
  const io = new IntersectionObserver((entries) => {
    // Batched deliveries arrive oldest-first — only the newest record is truth.
    const e = entries[entries.length - 1];
    onscreen = e?.isIntersecting !== false;
    onscreen ? play() : pause();
  });
  io.observe(host);

  const renderOnce = () => {
    const t = (performance.now() - t0) / 1000;
    snow(t);
    userUpdate?.(t, 1 / 30);
    renderer.render(scene, camera);
  };

  return {
    scene,
    camera,
    world: () => ({ w: worldW, h: worldH }),
    start(update) {
      userUpdate = update;
      if (prefersReducedMotion()) {
        renderOnce();
        return;
      }
      running = true;
      play();
    },
    renderOnce,
    dispose() {
      running = false;
      pause();
      document.removeEventListener("visibilitychange", onVis);
      io.disconnect();
      ro.disconnect();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
        // A canvas-generated texture is not reachable from the geometry, and a
        // reveal builds several per run; leaking them leaks GPU memory for the
        // life of the tab.
        const kill = (x: THREE.Material) => {
          const map = (x as unknown as { map?: THREE.Texture }).map;
          map?.dispose();
          x.dispose();
        };
        if (Array.isArray(m)) m.forEach(kill);
        else if (m) kill(m);
      });
      renderer.dispose();
      canvas.remove();
    },
  };
}
