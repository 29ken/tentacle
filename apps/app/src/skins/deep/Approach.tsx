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
import { HIT_LAST_MS } from "./three/orbTiming.ts";
import type { OrbHandle } from "./three/orbScene.ts";
import { grainDataUrl } from "./grainTexture.ts";

type Mod = typeof import("./three/orbScene.ts");

let warm: Promise<Mod> | null = null;

export function prewarmApproach(): void {
  if (!warm) warm = import("./three/orbScene.ts");
}

/** How long the flood takes to own the frame. Matches hx-flood in deep.css.
 *  500 rather than 520 so the whole opener lands on six seconds exactly. */
const FLOOD_MS = 500;
/**
 * The flood starts the instant the LAST orb reaches the lens — a moment the
 * scene's own geometry decides, so it is imported rather than guessed. Tuning
 * the camera or the orb speed retimes the DOM automatically; a hand-typed
 * number here would silently drift out of step with the shot.
 */
const FLOOD_AT = HIT_LAST_MS;
/** The whole opener, end to end: the impact, then the takeover. */
export const APPROACH_MS = FLOOD_AT + FLOOD_MS;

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
        const o = m.createOrbs(host.current, {
          colors,
          // Lost mid-approach: the canvas is black from here on, so the CSS
          // approach takes over (see Gate3D for the why).
          onLost: () => {
            if (dead) return;
            orbs.current?.dispose();
            orbs.current = null;
            setOk(false);
          },
        });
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
      {ok !== false && !flood && (
        <>
          <div className="hx-vignette" aria-hidden="true" />
          <div className="hx-grain" aria-hidden="true" style={{ backgroundImage: `url(${grainDataUrl()})` }} />
        </>
      )}
      {ok === false && fallback}
      {flood && <div className="hx-flood" aria-hidden="true" />}
    </div>
  );
}
