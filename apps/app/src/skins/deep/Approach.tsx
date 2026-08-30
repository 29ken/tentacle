/**
 * The ×5's opener, mounted — five orbs through the ring, and the flood that
 * carries their best colour into the first reveal.
 *
 * The flood is DOM rather than a quad in the scene, for one reason: it has to
 * survive the canvas being torn down. It is the cut itself, so it must still
 * be covering the frame at the instant the scene unmounts and the reveal
 * mounts, and a full-bleed div is the only thing that cannot flicker between
 * two WebGL contexts.
 *
 * The CSS opener stays as the fallback, exactly as the gate's does.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { OrbHandle } from "./three/orbScene.ts";

type Mod = typeof import("./three/orbScene.ts");

let warm: Promise<Mod> | null = null;

export function prewarmApproach(): void {
  if (!warm) warm = import("./three/orbScene.ts");
}

/** The whole opener, end to end. */
export const APPROACH_MS = 2600;
/** When the best colour starts taking the frame — as the last orb crosses. */
const FLOOD_AT = 1850;

export function Approach({
  colors,
  best,
  fallback,
}: {
  /** One per draw, best LAST. */
  colors: string[];
  /** The colour that takes the frame. */
  best: string;
  fallback: ReactNode;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const orbs = useRef<OrbHandle | null>(null);
  const [ok, setOk] = useState<boolean | null>(null);
  const [flood, setFlood] = useState(false);

  useEffect(() => {
    let dead = false;
    prewarmApproach();
    warm!
      .then((m) => {
        if (dead || !host.current) return;
        const o = m.createOrbs(host.current, { colors });
        if (!o) {
          setOk(false);
          return;
        }
        orbs.current = o;
        setOk(true);
      })
      .catch(() => !dead && setOk(false));
    const t = window.setTimeout(() => setFlood(true), FLOOD_AT);
    return () => {
      dead = true;
      window.clearTimeout(t);
      orbs.current?.dispose();
      orbs.current = null;
    };
    // one scene per run; the parent remounts per draw
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="hx-approach" style={{ ["--hx-color" as string]: best }}>
      <div className="hx-gl" ref={host} aria-hidden="true" />
      {ok === false && fallback}
      {flood && <div className="hx-flood" aria-hidden="true" />}
    </div>
  );
}
