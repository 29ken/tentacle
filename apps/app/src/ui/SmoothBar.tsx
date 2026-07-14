import { useEffect, useRef, type CSSProperties } from "react";
import type { RenderProgress } from "./osmdView.ts";

/**
 * A progress bar that keeps MOVING while the main thread is blocked.
 *
 * Rendering a score is a handful of synchronous OSMD calls, each one a frame the page
 * cannot paint in. A React-driven `width: 42%` therefore sits dead still for seconds and
 * then jumps to 100% — the bar was measuring the wrong thing (measures drawn) and could
 * not have animated even if it measured the right one. Both halves are fixed here:
 *
 *  - we animate `transform: scaleX()` (on its own layer via `will-change`), which WebKit
 *    runs on the compositor — it keeps sliding right through a frame that JS has seized;
 *  - every real update carries `next` + `etaMs` (see osmdView), so between updates the bar
 *    eases toward where the next one is expected to land, over the time it should take.
 *
 * The easing decelerates and stops short of full (CREEP_MAX), so a bad estimate under-runs
 * — the bar slows to a crawl near the end rather than sitting at 100% on a frozen screen.
 * A real `value` of 1 always snaps it home.
 */

/** An estimate may never paint a finished bar — only a measured 1 can. */
const CREEP_MAX = 0.97;
const SNAP_MS = 160;
/** Fast-out, slow-in: covers ground early, then crawls if the estimate ran short. */
const EASE = "cubic-bezier(0.1, 0.75, 0.25, 1)";

/** Where the fill VISUALLY is right now — mid-transition included, so retargeting on a
 * real update continues from the current position instead of jumping back. */
function currentScaleX(el: HTMLElement): number {
  try {
    const m = getComputedStyle(el).transform;
    const inner = m?.match(/matrix\(([^)]+)\)/)?.[1];
    return inner ? Number.parseFloat(inner.split(",")[0]) || 0 : 0;
  } catch {
    return 0; // jsdom / no layout — the bar is decorative, never break the render over it
  }
}

export function SmoothBar({ value, next, etaMs }: RenderProgress): JSX.Element {
  const fillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = fillRef.current;
    if (!el) return;
    const done = value >= 1;
    // Never go backwards: the creep may already be ahead of the last measured value.
    const from = Math.max(currentScaleX(el), value, 0);
    const to = done ? 1 : Math.max(from, Math.min(CREEP_MAX, next ?? value));
    const ms = done ? SNAP_MS : Math.max(SNAP_MS, Math.round(etaMs ?? 0));

    el.style.transition = "none";
    el.style.transform = `scaleX(${from})`;
    void el.offsetWidth; // flush the jump, or the line below has nothing to transition FROM
    el.style.transition = `transform ${ms}ms ${EASE}`;
    el.style.transform = `scaleX(${to})`;
  }, [value, next, etaMs]);

  return (
    <div style={trackStyle}>
      <div ref={fillRef} style={fillStyle} />
    </div>
  );
}

const trackStyle: CSSProperties = {
  width: "min(280px, 70vw)",
  height: 8,
  borderRadius: 4,
  background: "rgba(0,0,0,0.12)",
  overflow: "hidden",
};

const fillStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  borderRadius: 4,
  background: "#2563eb",
  transform: "scaleX(0)",
  transformOrigin: "left center",
  willChange: "transform", // promote to its own layer, so the animation is compositor-side
};
