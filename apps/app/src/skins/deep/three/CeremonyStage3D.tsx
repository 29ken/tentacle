/**
 * The retrieval, staged in real light — the 3D scene behind Ceremony.tsx's
 * unchanged choreography (state machine, haptics, sounds-later all live in the
 * parent; this component only renders phase/progress).
 *
 *   approach  Inky swims in from the dark right, the concretion settles into
 *             the pool of light
 *   ready     everything waits; the seam is dark
 *   prying    the shell strains under the press; the seam glows with progress;
 *             each crack parts the halves a hair and puffs silt
 *   risen     the halves hinge open, the treasure rises turning into the rig's
 *             rim lights, Inky gives his one bounce
 *
 * If WebGL is unavailable the parent keeps its SVG scene instead.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { buildInky, type InkyBuild } from "./inkyMesh.ts";
import { buildConcretion, buildTreasure, type ConcretionBuild, type TreasureBuild } from "./treasureMesh.ts";
import { createStage, DEEP, prefersReducedMotion, type Stage } from "./stage.ts";

export type CeremonyPhase = "approach" | "ready" | "prying" | "risen";

const ease = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

/** A falling silt puff — 36 points, drifts down and fades over ~1.2s. */
function makeSilt(at: THREE.Vector3, seed: number): { points: THREE.Points; born: number } {
  const N = 36;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const a = (i * 2.399963 + seed) % (Math.PI * 2);
    const r = 0.15 + ((i * 0.618 + seed) % 1) * 0.6;
    pos[i * 3] = at.x + Math.cos(a) * r;
    pos[i * 3 + 1] = at.y + ((i * 0.37) % 1) * 0.3;
    pos[i * 3 + 2] = at.z + Math.sin(a) * r * 0.6;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: 0x8ba3b8,
    size: 0.04,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
  });
  return { points: new THREE.Points(geo, mat), born: performance.now() };
}

export function CeremonyStage3D({
  phase,
  progress,
  cracks,
  artId,
  onUnavailable,
}: {
  phase: CeremonyPhase;
  /** Pry progress 0..1 (drives the seam glow). */
  progress: number;
  /** Crack stages fired so far (0..3). */
  cracks: number;
  artId: string;
  onUnavailable: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Stage | null>(null);
  const inkyRef = useRef<InkyBuild | null>(null);
  const shellRef = useRef<ConcretionBuild | null>(null);
  const treasureRef = useRef<TreasureBuild | null>(null);
  const stateRef = useRef({ phase, progress, cracks, phaseAt: performance.now() });
  const siltRef = useRef<{ points: THREE.Points; born: number }[]>([]);
  const lastCracks = useRef(0);

  // Track props into the render loop's snapshot; stamp phase transitions.
  useEffect(() => {
    if (stateRef.current.phase !== phase) stateRef.current.phaseAt = performance.now();
    stateRef.current.phase = phase;
    stateRef.current.progress = progress;
    stateRef.current.cracks = cracks;
    const calm = prefersReducedMotion();
    // A new crack puffs silt off the shell — except under reduced motion,
    // where the still frame would keep a frozen dot cloud forever.
    if (!calm && cracks > lastCracks.current && stageRef.current && shellRef.current) {
      const burst = makeSilt(shellRef.current.group.position.clone(), cracks * 1.7);
      siltRef.current.push(burst);
      stageRef.current.scene.add(burst.points);
    }
    lastCracks.current = cracks;
    // The running loop repaints on its own ~60 times per pry; only the
    // reduced-motion path (no loop) needs an explicit frame per change.
    if (calm) stageRef.current?.renderOnce();
  }, [phase, progress, cracks]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const s = createStage(host);
    if (!s) {
      onUnavailable();
      return;
    }
    stageRef.current = s;
    s.camera.position.set(0, 0.6, 6.4);
    s.camera.lookAt(0, -0.2, 0);

    // the pool of light on the floor
    const floor = new THREE.Mesh(
      new THREE.CylinderGeometry(3.2, 3.4, 0.16, 48),
      new THREE.MeshStandardMaterial({ color: 0x0b1322, roughness: 0.92 }),
    );
    floor.position.y = -1.5;
    s.scene.add(floor);
    const pool = new THREE.SpotLight(0xcfe8ea, 60, 14, 0.5, 0.55, 1.6);
    pool.position.set(0, 6, 1.2);
    pool.target.position.set(0, -1.4, 0);
    s.scene.add(pool, pool.target);

    // Inky, small, to the right — he hauls, sets, watches, bounces.
    const inky = buildInky({ scale: 0.62, freckles: 5, glow: 0.5, awake: true });
    inky.group.position.set(4.6, -0.75, 0.4); // approach start (off in the dark)
    inkyRef.current = inky;
    s.scene.add(inky.group);

    // the shell
    const shell = buildConcretion();
    shell.group.position.set(0, -1.05, 0);
    shell.group.scale.setScalar(0.9);
    shellRef.current = shell;
    s.scene.add(shell.group);

    const reduced = prefersReducedMotion();

    s.start((t) => {
      const st = stateRef.current;
      const since = (performance.now() - st.phaseAt) / 1000;

      // Inky's journey
      const ink = inkyRef.current;
      if (ink) {
        ink.update(t);
        if (st.phase === "approach") {
          const k = ease(since / 2.6);
          ink.group.position.x = 4.6 - k * 2.55;
        } else {
          ink.group.position.x = 2.05;
          if (st.phase === "risen") {
            // his one bounce — a squash-and-stretch beat just after the split
            const b = Math.max(0, Math.min(1, (since - 0.55) / 0.9));
            const squash = Math.sin(b * Math.PI);
            ink.group.scale.setScalar(0.62);
            ink.group.scale.y = 0.62 * (1 - 0.18 * squash * Math.cos(b * Math.PI * 2));
            ink.group.position.y = -0.75 + 0.28 * squash;
          }
        }
      }

      // the shell: settle, strain, part, open
      const sh = shellRef.current;
      if (sh) {
        if (st.phase === "approach") {
          const k = ease((since - 1.2) / 1.4);
          sh.group.visible = k > 0;
          sh.group.position.y = -1.5 + k * 0.45;
          sh.setState(0, 0, 0);
        } else if (st.phase === "risen") {
          const k = reduced ? 1 : ease(since / 0.9);
          sh.setState(1, 3, k);
        } else {
          sh.group.visible = true;
          sh.group.position.y = -1.05;
          sh.setState(st.progress, st.cracks, 0);
          // strain: a barely-there shiver while the press is down
          const shiver = st.phase === "prying" ? Math.sin(t * 41) * 0.012 * (0.4 + st.progress) : 0;
          sh.group.rotation.z = shiver;
        }
        sh.update?.(t);
      }

      // the treasure rises into the light
      if (st.phase === "risen") {
        if (!treasureRef.current) {
          const tr = buildTreasure(artId);
          tr.group.position.set(0, -0.9, 0);
          tr.group.scale.setScalar(0.01);
          treasureRef.current = tr;
          s.scene.add(tr.group);
        }
        const tr = treasureRef.current;
        const k = reduced ? 1 : ease((since - 0.35) / 1.3);
        tr.group.position.y = -0.9 + k * 1.45;
        tr.group.scale.setScalar(0.01 + k * 1.05);
        tr.group.rotation.y = t * 0.35;
        tr.update?.(t);
      }

      // silt bursts age out
      const now = performance.now();
      siltRef.current = siltRef.current.filter((b) => {
        const age = (now - b.born) / 1200;
        if (age >= 1) {
          s.scene.remove(b.points);
          b.points.geometry.dispose();
          (b.points.material as THREE.Material).dispose();
          return false;
        }
        b.points.position.y = -age * 0.5;
        (b.points.material as THREE.PointsMaterial).opacity = 0.8 * (1 - age);
        return true;
      });
    });

    return () => {
      s.dispose();
      stageRef.current = null;
      inkyRef.current = null;
      shellRef.current = null;
      treasureRef.current = null;
      siltRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one scene per ceremony
  }, []);

  return <div ref={hostRef} className="cer3d-host" aria-hidden="true" />;
}

/** The treasure alone on a slow turntable — the den's lift overlay. */
export function TreasureViewer3D({
  artId,
  onUnavailable,
}: {
  artId: string;
  onUnavailable: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const s = createStage(host);
    if (!s) {
      onUnavailable();
      return;
    }
    s.camera.position.set(0, 0.3, 3.4);
    s.camera.lookAt(0, 0, 0);
    const glow = new THREE.PointLight(DEEP.teal, 6, 8, 2);
    glow.position.set(0, -1.2, 1);
    s.scene.add(glow);
    const tr = buildTreasure(artId);
    s.scene.add(tr.group);
    s.start((t) => {
      tr.group.rotation.y = t * 0.4;
      tr.group.position.y = Math.sin(t * 0.6) * 0.05;
      tr.update?.(t);
    });
    return () => s.dispose();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one viewer per mount
  }, [artId]);
  return <div ref={hostRef} className="lift3d-host" aria-hidden="true" />;
}
