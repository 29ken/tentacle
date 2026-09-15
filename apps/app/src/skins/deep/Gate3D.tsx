/**
 * The WebGL gate, mounted — and the honest fallback when it cannot be had.
 *
 * three.js is ~360 kB of engine, so it is imported DYNAMICALLY and warmed the
 * moment the door mounts (prewarmGate). By the time a child has read the
 * banner and pressed Draw the chunk is parsed, and the reveal starts on the
 * first frame instead of after a network round trip.
 *
 * FALLBACK IS NOT OPTIONAL. A WebGL context can be refused for reasons that
 * have nothing to do with the device being old — a backgrounded tab that lost
 * its context, too many live contexts, a locked-down WebView. So the CSS gate
 * stays in the tree and renders whenever the scene did not come up, which also
 * means the reveal keeps working with zero JS-driven animation under reduced
 * motion. And a context that came up can still be taken away mid-reveal (iOS
 * reclaims them under memory pressure); the scene reports that, and the CSS
 * gate takes over from there — otherwise the tunnel, gate and prize would
 * vanish to black with the DOM light still suppressed.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { GateHandle, GatePhase, GateOpts } from "./three/gateScene.ts";
import { grainDataUrl } from "./grainTexture.ts";

type Mod = typeof import("./three/gateScene.ts");

let warm: Promise<Mod> | null = null;

/** Start fetching the engine. Idempotent, and safe to call from a render. */
export function prewarmGate(): void {
  if (!warm) warm = import("./three/gateScene.ts");
}

export function Gate3D({
  phase,
  opts,
  fallback,
  onReady,
}: {
  phase: GatePhase;
  opts: GateOpts;
  /** The CSS gate, used when WebGL is unavailable. */
  fallback: ReactNode;
  /** Told once the scene is up, or has failed. The caller uses it to drop the
   *  flat DOM light — a ray fan and a light pillar drawn across a perspective
   *  tunnel are straight lines that ignore its vanishing point, and they read
   *  as exactly what they are. */
  onReady?: (ok: boolean) => void;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const gate = useRef<GateHandle | null>(null);
  const [ok, setOk] = useState<boolean | null>(null);
  // read by the async mount, so a phase change that lands before the engine
  // does is not lost
  const latest = useRef(phase);
  latest.current = phase;
  const ready = useRef(onReady ?? (() => {}));
  ready.current = onReady ?? (() => {});

  useEffect(() => {
    let dead = false;
    prewarmGate();
    warm!
      .then((m) => {
        if (dead || !host.current) return;
        const g = m.createGate(host.current, {
          ...opts,
          onLost: () => {
            if (dead) return;
            gate.current?.dispose();
            gate.current = null;
            setOk(false);
            ready.current(false);
          },
        });
        if (!g) {
          setOk(false);
          ready.current(false);
          return;
        }
        gate.current = g;
        g.setPhase(latest.current);
        setOk(true);
        ready.current(true);
      })
      .catch(() => {
        if (dead) return;
        setOk(false);
        ready.current(false);
      });
    return () => {
      dead = true;
      gate.current?.dispose();
      gate.current = null;
    };
    // one scene per reveal; the parent remounts with a fresh key per draw
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    gate.current?.setPhase(phase);
  }, [phase]);

  return (
    <>
      <div className="hx-gl" ref={host} aria-hidden="true" />
      {ok !== false && (
        <>
          <div className="hx-vignette" aria-hidden="true" />
          <div className="hx-grain" aria-hidden="true" style={{ backgroundImage: `url(${grainDataUrl()})` }} />
        </>
      )}
      {ok === false && fallback}
    </>
  );
}
