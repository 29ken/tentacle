/**
 * The home stage in 3D — Inky (or the egg) under the underwater rig, with a
 * caustic-lit ledge below. Rebuilds the creature only when a build-shaping
 * parameter changes (stage, freckle count, awake); the glow charge updates
 * imperatively. If WebGL can't start, the caller renders the SVG fallback.
 */
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { HeroStats } from "../../milestones.ts";
import { freckleCount, glowCharge, inkyScale, inkyStage, isResting } from "../inkyStages.ts";
import { buildEgg, buildInky, type InkyBuild } from "./inkyMesh.ts";
import { createStage, type Stage } from "./stage.ts";

/** The seafloor ledge he stands on — a soft disc catching the rig's light. */
function addLedge(stage: Stage): void {
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(2.6, 2.9, 0.18, 48),
    new THREE.MeshStandardMaterial({ color: 0x0d1626, roughness: 0.9 }),
  );
  disc.position.y = -1.55;
  stage.scene.add(disc);
}

export function InkyHero3D({
  stats,
  onUnavailable,
}: {
  stats: HeroStats;
  /** WebGL refused — the parent swaps in the SVG hero. */
  onUnavailable: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Stage | null>(null);
  const buildRef = useRef<InkyBuild | null>(null);
  const [failed, setFailed] = useState(false);

  const stage = inkyStage(stats);
  const scale = inkyScale(stats);
  const freckles = freckleCount(stats);
  const resting = isResting(stats);
  const glow = glowCharge(stats);

  // The stage lives for the component's life.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const s = createStage(host);
    if (!s) {
      setFailed(true);
      onUnavailable();
      return;
    }
    stageRef.current = s;
    addLedge(s);
    s.start((t) => buildRef.current?.update(t));
    return () => {
      s.dispose();
      stageRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one stage per mount
  }, []);

  // (Re)build the creature only when a SHAPE-defining input changes; the
  // continuous inputs (scale, glow) apply imperatively below.
  useEffect(() => {
    const s = stageRef.current;
    if (!s) return;
    if (buildRef.current) {
      s.scene.remove(buildRef.current.group);
      buildRef.current.group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose();
        const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m?.dispose();
      });
    }
    const b =
      stage === "egg" ? buildEgg() : buildInky({ scale, freckles, glow, awake: !resting });
    b.group.position.y = stage === "egg" ? -0.55 : -0.25;
    buildRef.current = b;
    s.scene.add(b.group);
    s.renderOnce();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scale/glow are imperative
  }, [stage, freckles, resting]);

  // Continuous growth + today's charge, without rebuilding.
  useEffect(() => {
    const b = buildRef.current;
    if (!b) return;
    if (stage !== "egg") b.group.scale.setScalar(scale);
    b.setCharge(glow);
    stageRef.current?.renderOnce();
  }, [scale, glow, stage]);

  if (failed) return null;
  return (
    <div
      ref={hostRef}
      className="inky3d-host"
      role="img"
      aria-label={
        stage === "egg"
          ? "An egg in the den — practice to hatch it"
          : `Inky — ${stage}${resting ? ", sleeping" : ""}`
      }
    />
  );
}
