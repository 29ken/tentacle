/**
 * The den's hoard, rendered as real objects in ONE WebGL context.
 *
 * Everything you have earned and everything you have not sits on the same
 * shelf under the same underwater light: treasures with their true materials
 * (nacre, ammolite, glass, brass, bone) and locked rungs as crusted
 * concretions whose seams glow with how close you are. A flat-on orthographic
 * camera means a slot's screen fraction IS its world position, so the DOM hit
 * targets in Den.tsx line up with what you see without any projection math.
 *
 * One context, one loop, ~26 small objects — cheap enough for the 2018 phone
 * floor, and the whole thing yields to the SVG shelf if WebGL says no.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { itemScale, toWorld, type PlacedItem } from "../denLayout.ts";
import { buildConcretion, buildTreasure } from "./treasureMesh.ts";
import { createStage, type Stage } from "./stage.ts";

interface Piece {
  group: THREE.Group;
  update?: (t: number) => void;
  /** Phase offset so a shelf of treasures doesn't turn in lockstep. */
  phase: number;
  earned: boolean;
}

function disposeGroup(g: THREE.Object3D): void {
  g.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(m)) m.forEach((x) => x.dispose());
    else m?.dispose();
  });
}

export function Den3D({
  items,
  onUnavailable,
}: {
  items: PlacedItem[];
  onUnavailable: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Stage | null>(null);
  const piecesRef = useRef<Piece[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // Rebuild only when the hoard's *shape* changes — not on every stat tick.
  const signature = items.map((i) => `${i.id}:${i.kind}:${i.seam.toFixed(2)}`).join("|");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const s = createStage(host, { ortho: true, frustumH: 10, fog: false });
    if (!s) {
      onUnavailable();
      return;
    }
    stageRef.current = s;

    // A soft floor glow so pieces feel lit from the ledge, not floating.
    const glow = new THREE.PointLight(0x3fe0c8, 6, 26, 2);
    glow.position.set(0, -4.5, 4);
    s.scene.add(glow);

    s.start((t) => {
      for (const p of piecesRef.current) {
        // earned pieces turn slowly in the light; crusted ones only breathe
        if (p.earned) p.group.rotation.y = t * 0.18 + p.phase;
        p.group.position.y += Math.sin(t * 0.5 + p.phase) * 0.0016;
        p.update?.(t);
      }
    });

    return () => {
      s.dispose();
      stageRef.current = null;
      piecesRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one context per den
  }, []);

  // (Re)populate the shelf.
  useEffect(() => {
    const s = stageRef.current;
    if (!s) return;
    for (const p of piecesRef.current) {
      s.scene.remove(p.group);
      disposeGroup(p.group);
    }
    const world = s.world();
    const perRow = new Map<number, number>();
    for (const it of itemsRef.current) perRow.set(it.row, (perRow.get(it.row) ?? 0) + 1);

    piecesRef.current = itemsRef.current
      .filter((it) => it.kind !== "awaiting") // that one waits at the den mouth
      .map((it) => {
        const built =
          it.kind === "earned"
            ? buildTreasure(it.artId)
            : (() => {
                const c = buildConcretion();
                c.setState(it.seam, 0, 0);
                return c;
              })();
        const { x, y } = toWorld(it, world);
        const scale = itemScale(perRow.get(it.row) ?? 1, world);
        built.group.position.set(x, y, 0);
        built.group.scale.setScalar(scale);
        // a little tilt so a shelf of spheres isn't a row of dots
        built.group.rotation.x = -0.18;
        s.scene.add(built.group);
        return {
          group: built.group,
          update: built.update,
          phase: (it.nx + it.ny) * 6.2,
          earned: it.kind === "earned",
        };
      });
    s.renderOnce();
  }, [signature]);

  return <div ref={hostRef} className="den3d-host" aria-hidden="true" />;
}
