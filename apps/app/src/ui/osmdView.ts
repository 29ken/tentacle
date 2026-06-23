import { useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";

/**
 * Shared performance plumbing for the OSMD viewers (ScoreView, AnnotatedScore).
 *
 * Both components used to rely on OSMD's `autoResize`, which re-lays-out the
 * ENTIRE score synchronously on every window-resize burst with no check that
 * the width actually changed. On a phone, one orientation flip fires several
 * resize events spaced past OSMD's 200 ms debounce, so rotating and rotating
 * back could queue four full re-layouts back to back — seconds of blocked main
 * thread during which the playback cursor (and the whole UI) froze. The hook
 * here replaces that: one debounced re-layout per settled WIDTH change, and
 * none at all when the width comes back unchanged (rotate → rotate back).
 */

/** Wait this long after the last size change before re-laying-out, so a
 * rotation (which fires several resize events as bars/insets settle) costs
 * one render, not one per event. */
const RESIZE_DEBOUNCE_MS = 300;

/** Viewport width at or under which we consider the device a phone. Sits
 * between styles.css's 419px (narrow phone) and 880px (wide) breakpoints. */
const PHONE_MAX_WIDTH = 600;

/**
 * Starting zoom for an OSMD viewer: phones get a smaller value — the desktop
 * default engraves far too large on a ~400px-wide screen. Read once at module
 * use; the user can still zoom freely afterwards.
 */
export function defaultZoom(desktop: number, phone: number): number {
  if (typeof window === "undefined") return desktop;
  return window.innerWidth <= PHONE_MAX_WIDTH ? phone : desktop;
}

/**
 * Width-aware replacement for OSMD's `autoResize`.
 *
 * Watches the host's size; when it SETTLES at a width different from the one
 * the score was last rendered at (`renderedWidthRef`, stamped by the caller
 * after every render), runs `relayout` — exactly once. Height-only changes
 * (including the ones OSMD's own render causes) never re-render, which also
 * makes the observer loop-proof. `onAnySizeChange`, when given, runs on every
 * observed change via rAF — for cheap decoration fix-ups (overlay arrows) that
 * must track font loads / late layout shifts without a full re-layout.
 *
 * `relayout` and `onAnySizeChange` must be referentially stable (useCallback).
 */
export function useOsmdResize(
  hostRef: RefObject<HTMLDivElement>,
  renderedWidthRef: MutableRefObject<number>,
  relayout: () => void,
  onAnySizeChange?: () => void,
): void {
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    let timer = 0;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (onAnySizeChange) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(onAnySizeChange);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (host.clientWidth !== renderedWidthRef.current) relayout();
      }, RESIZE_DEBOUNCE_MS);
    });
    ro.observe(host);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [hostRef, renderedWidthRef, relayout, onAnySizeChange]);
}

const clampTo = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Two-finger pinch-to-zoom for an OSMD viewer (pieces, scales, annotated report).
 *
 * Re-laying-out OSMD on every pinch frame would be unusably janky on a large score
 * (each `render()` is a synchronous multi-measure layout), so during the gesture we
 * only CSS-`scale()` the host SVG — instant, GPU-composited — around the pinch focal
 * point, and commit ONE real re-render at the end through `commit` (the caller's
 * normal zoom path). While pinching we add a `pinching` class to the wrap so CSS can
 * (a) lock `touch-action` and (b) hide the absolutely-positioned overlays (arrows /
 * flags / the tap popup) that are siblings of the host and so don't ride its
 * transform; and we flip `activeRef` so the caller's tap/seek handlers stand down.
 *
 * Touch events (not Pointer): iOS WKWebView hands us both fingers in `e.touches`
 * directly, and a NON-PASSIVE `touchmove` that calls `preventDefault` is the
 * reliable way to stop the page panning/scrolling under the pinch.
 *
 * `getZoom`/`commit`/`min`/`max` are read live from a ref, so the caller may pass
 * fresh closures each render without re-binding the listeners.
 */
export function usePinchZoom(
  wrapRef: RefObject<HTMLElement>,
  hostRef: RefObject<HTMLElement>,
  opts: {
    getZoom: () => number;
    commit: (zoom: number) => void;
    min: number;
    max: number;
    /** Called when a pinch begins — lets the caller cancel any nascent tap/drag. */
    onStart?: () => void;
  },
): { activeRef: MutableRefObject<boolean> } {
  const activeRef = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const wrap = wrapRef.current;
    const host = hostRef.current;
    if (!wrap || !host || typeof window === "undefined") return;

    let startDist = 0;
    let startZoom = 1;
    let scale = 1; // latest preview scale relative to startZoom
    const dist = (t: TouchList) =>
      Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

    const reset = () => {
      activeRef.current = false;
      host.style.transform = "";
      host.style.transformOrigin = "";
      host.style.willChange = "";
      wrap.classList.remove("pinching");
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const d = dist(e.touches);
      if (d <= 0) return;
      startDist = d;
      startZoom = optsRef.current.getZoom();
      scale = 1;
      activeRef.current = true;
      // Anchor the scale at the pinch midpoint (host-local, pre-transform) so the
      // point between the fingers stays put as the sheet grows/shrinks.
      const r = host.getBoundingClientRect();
      const fx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
      const fy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
      host.style.transformOrigin = `${fx}px ${fy}px`;
      host.style.willChange = "transform";
      wrap.classList.add("pinching");
      optsRef.current.onStart?.();
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!activeRef.current || e.touches.length !== 2) return;
      e.preventDefault(); // hold the sheet still under the pinch
      const { min, max } = optsRef.current;
      const target = clampTo((startZoom * dist(e.touches)) / startDist, min, max);
      scale = target / startZoom;
      host.style.transform = `scale(${scale})`;
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!activeRef.current) return;
      if (e.touches.length >= 2) return; // a finger lifted but two remain — keep going
      const { min, max } = optsRef.current;
      const committed = clampTo(startZoom * scale, min, max);
      reset();
      if (Math.abs(committed - startZoom) > 1e-3) optsRef.current.commit(committed);
    };

    wrap.addEventListener("touchstart", onTouchStart, { passive: false });
    wrap.addEventListener("touchmove", onTouchMove, { passive: false });
    wrap.addEventListener("touchend", onTouchEnd);
    wrap.addEventListener("touchcancel", onTouchEnd);
    return () => {
      wrap.removeEventListener("touchstart", onTouchStart);
      wrap.removeEventListener("touchmove", onTouchMove);
      wrap.removeEventListener("touchend", onTouchEnd);
      wrap.removeEventListener("touchcancel", onTouchEnd);
      reset();
    };
  }, [wrapRef, hostRef]);

  // Stable wrapper so callers can list it in hook deps without re-creating handlers
  // every render (activeRef itself is already a stable useRef).
  return useRef({ activeRef }).current;
}

/** Yields a full frame so a paint (the spinner, the measures drawn so far) lands
 * and any queued tap/scroll is serviced before we seize the thread again.
 *
 * The subtlety: an rAF callback fires right BEFORE the browser paints, and a
 * promise that resolves inside it continues as a MICROTASK — which the event loop
 * drains immediately after the callback, still before paint and before input is
 * serviced. So `requestAnimationFrame(resolve)` alone does NOT yield: the next
 * synchronous render runs ahead of the very paint/tap-handling this exists to
 * allow, and the UI stays frozen for the whole progressive render. Bouncing
 * through a macrotask (setTimeout) scheduled from inside the rAF resumes us only
 * AFTER this frame has painted and the browser has processed pending input — the
 * actual breather. setTimeout fallback for environments without rAF. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 16);
    }
  });
}

/** OSMD's default "no upper limit" — draw every measure. Matches its own default
 * (EngravingRules.MaxMeasureToDrawNumber = Number.MAX_VALUE); any value past the
 * measure count is clamped to the last measure. */
const DRAW_ALL_MEASURES = Number.MAX_SAFE_INTEGER;
/** Below this many measures a score renders in one fast pass; chunking it would
 * only add the ~2x redraw overhead for no perceptible responsiveness win. */
const PROGRESSIVE_MIN_MEASURES = 24;
/** First measure window; each subsequent window doubles, so the extra redraws sum
 * to ~2x a single render (8 + 16 + … + N ≈ 2N) rather than growing quadratically. */
const PROGRESSIVE_FIRST_WINDOW = 8;

export interface ProgressiveRender {
  /** Resolves once the FULL score has been drawn (or the render was cancelled). */
  done: Promise<void>;
  /** Abort an in-flight render and restore OSMD to draw the whole score next time. */
  cancel: () => void;
}

/**
 * Render `osmd` without freezing the UI for seconds on large scores.
 *
 * OSMD's `render()` lays out and builds the entire score's SVG in one synchronous
 * pass — for a piece with thousands of notes that's a multi-second frame during
 * which NOTHING responds (taps, button presses, scrolling), because the page's
 * single thread is busy the whole time. A single `render()` can't be made async,
 * but the score CAN be drawn in widening measure windows: draw the first few bars
 * (fast — the user sees notation and can already scroll), yield a frame so queued
 * input and scrolling are serviced, widen the window, draw again, until the whole
 * score is up. Windows double each step so the redraw overhead stays ~2x one
 * render, not O(N²). Small scores (< PROGRESSIVE_MIN_MEASURES) skip all this.
 *
 * `onChunk` runs after each window — for decoration the caller keeps roughly in
 * sync as the score grows; the final, geometry-exact decoration belongs after
 * `done` resolves. Cancel (on unmount / a new load / a zoom or resize render) is
 * synchronous and restores OSMD's draw-everything default, so the superseding
 * render isn't accidentally clipped to a partial window.
 */
export function renderProgressively(
  osmd: OpenSheetMusicDisplay,
  onChunk?: () => void,
): ProgressiveRender {
  let cancelled = false;
  const drawAll = () => {
    try {
      osmd.setOptions({ drawUpToMeasureNumber: DRAW_ALL_MEASURES });
    } catch {
      /* options set during teardown — ignore */
    }
  };
  // SourceMeasures is the positional measure list; drawUpToMeasureNumber is 1-based
  // positional (it maps to MaxMeasureToDrawIndex = n - 1), so the count lines up.
  const total: number = (osmd as any).Sheet?.SourceMeasures?.length ?? 0;

  const run = async (): Promise<void> => {
    if (total <= PROGRESSIVE_MIN_MEASURES) {
      osmd.render();
      return;
    }
    // Yield up front so the "Rendering…" spinner paints and any pending tap is
    // serviced before we start seizing frames.
    await nextFrame();
    try {
      for (let upTo = PROGRESSIVE_FIRST_WINDOW; upTo < total; upTo *= 2) {
        if (cancelled) return;
        osmd.setOptions({ drawUpToMeasureNumber: upTo });
        osmd.render();
        onChunk?.();
        await nextFrame();
      }
      if (cancelled) return;
      drawAll();
      osmd.render();
    } finally {
      // Never leave a partial window set for the next render (zoom/resize/reload).
      drawAll();
    }
  };

  const done = run().catch(() => {
    if (cancelled) return;
    // Anything unexpected mid-chunk: fall back to one full render so the score
    // still shows rather than getting stuck at a partial window.
    try {
      drawAll();
      osmd.render();
    } catch {
      /* teardown — harmless */
    }
  });

  return {
    done,
    cancel: () => {
      cancelled = true;
      drawAll(); // synchronous, so a render right after this is full, not a window
    },
  };
}

/**
 * Warm the notation engine while the user is still on the home screen: the
 * OSMD bundle (~1 MB) lives in a lazy chunk that otherwise downloads + parses
 * only when the first score view opens — a visible chunk of its load time on
 * a phone. Fire-and-forget; failures just mean the lazy import pays as before.
 * (setTimeout, not requestIdleCallback — WebKit/iOS doesn't implement rIC.)
 */
export function prefetchScoreViewers(delayMs = 1500): () => void {
  const t = window.setTimeout(() => {
    void import("../omr/ScoreView.tsx").catch(() => undefined);
    void import("../scoring/AnnotatedScore.tsx").catch(() => undefined);
  }, delayMs);
  return () => window.clearTimeout(t);
}

/**
 * Position OSMD's playback cursor (the vertical line) at a beat — quarter notes
 * from the top, the unit the scoring timeline uses. OSMD's iterator timestamps
 * are in whole notes, so beat = RealValue * 4. Best-effort across OSMD versions.
 *
 * Shared by ScoreView (live-play follow + seek) and AnnotatedScore (recording-
 * playback follow). It continues forward from the last placement so advancing
 * the cursor per frame stays O(notes) overall, rewinding only on a backward seek.
 */
export function placeCursorAtBeat(
  osmd: OpenSheetMusicDisplay,
  beat: number,
  scroll: boolean,
): void {
  try {
    const cursor = (osmd as any).cursor;
    if (!cursor) return;
    const lastBeat: number | undefined = cursor.__tentacleBeat;
    const it0 = cursor.Iterator ?? cursor.iterator;
    if (lastBeat === undefined || beat < lastBeat || !it0 || it0.EndReached) {
      cursor.reset();
    }
    const it = cursor.Iterator ?? cursor.iterator;
    while (it && !it.EndReached && (it.currentTimeStamp?.RealValue ?? 0) * 4 < beat - 1e-3) {
      it.moveToNext();
    }
    cursor.__tentacleBeat = beat;
    cursor.update();
    cursor.show();
    const el: HTMLElement | undefined = cursor.cursorElement;
    if (el) {
      el.style.touchAction = "none";
      el.style.cursor = "ew-resize";
      if (scroll) el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  } catch {
    /* cursor is decorative — never break rendering over it */
  }
}

/** Hide OSMD's cursor line (best-effort; safe across versions). */
export function hideCursor(osmd: OpenSheetMusicDisplay): void {
  try {
    const cursor = (osmd as any).cursor;
    cursor?.hide();
    if (cursor) cursor.__tentacleBeat = undefined;
  } catch {
    /* decorative — ignore */
  }
}
