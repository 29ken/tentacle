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

/** Leave a hair of slack so settling on the fit zoom never trips the scrollbar,
 * and — for a single-line scale — keeps it just under OSMD's wrap threshold so it
 * fills the width as ONE line instead of reflowing into cramped multi-line. */
const FIT_MARGIN = 0.94;

/**
 * Target zoom for the live-stage auto-fit: scale the currently-drawn engraving to
 * fill the section's LIMITING dimension without overflowing the other. For a short
 * scale (a single line, wide but not tall) the width is limiting, so it spreads
 * across the width at a readable size — rather than being blown up until OSMD wraps
 * it into several cramped lines just to fill the height (the old height-only fit's
 * "too big and clumped" failure). For taller content the height bounds it instead.
 *
 * `drawnW`/`drawnH` are the notation's drawn pixel size at `zoom`; `availW`/`availH`
 * the section's usable size. Returns the next zoom to try, or `null` when the sheet
 * already fills the section (only ever ENLARGES — a long score that already overflows
 * keeps its zoom and scrolls) or the step is too small to matter. Pure (no DOM/OSMD)
 * so the fit math is unit-testable; ScoreView drives the render/measure loop around it.
 */
export function fitZoomFor(
  zoom: number,
  drawnW: number,
  drawnH: number,
  availW: number,
  availH: number,
  min: number,
  max: number,
): number | null {
  if (drawnW <= 0 || drawnH <= 0 || availW <= 0 || availH <= 0) return null;
  // Fill whichever dimension runs out first; the margin keeps a one-line scale just
  // under the wrap threshold (host width ≈ availW, so 1.0 would sit right on it).
  const scale = Math.min((availW * FIT_MARGIN) / drawnW, (availH * FIT_MARGIN) / drawnH);
  if (scale <= 1) return null; // already fills (or overflows) — don't shrink
  const next = clampTo(Math.round(zoom * scale * 100) / 100, min, max);
  if (next <= zoom + 0.01) return null; // converged, or already at the max zoom
  return next;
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
export function nextFrame(): Promise<void> {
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
/** Stop the up-front (spinner-gating) pass once the drawn notation is this many
 * viewport-heights tall: enough to fill the screen plus a buffer to scroll into
 * while the rest finishes in the background. Keeps the FIRST paint O(viewport),
 * not O(score), so opening a thousand-note piece is interactive in a frame or two
 * instead of after a multi-second whole-score layout. */
const FILL_SCREENS = 2.5;
/** Safety cap on widening steps in the fill pass, in case the height never settles
 * (zero-height container, fonts still loading): never loop more than this before
 * handing off to the background finish. log2(MAX_SAFE)/… — 24 windows is past any
 * real score (2^24 measures), so this only ever fires on a degenerate layout. */
const MAX_FILL_STEPS = 24;

const nowMs = (): number =>
  typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();

/**
 * Give a compact-mode page real top/bottom margin — `drawingParameters: "compact"` zeroes
 * them, leaving the first staff flush against the page edge, so the tempo/expression text
 * above it, the measure number, slurs and high ledger lines get shaved off the top.
 *
 * The catch, and why the top survived several attempts at this: in compact mode OSMD does
 * not read PageTopMargin AT ALL. Its layout is
 *
 *     y = rules.CompactMode ? rules.PageTopMarginNarrow : rules.PageTopMargin
 *
 * and PageTopMarginNarrow defaults to 0 — so the value we kept carefully re-applying after
 * every setOptions was never once consulted. BOTH have to be set. (Only the top has a
 * "narrow" variant; the bottom margin is read straight.)
 *
 * Must be re-applied after every setOptions, which re-runs the compact preset.
 */
export const PAGE_MARGIN_UNITS = 6;

export function applyPageMargins(osmd: OpenSheetMusicDisplay): void {
  try {
    const rules = (osmd as unknown as { EngravingRules?: Record<string, number> }).EngravingRules;
    if (!rules) return;
    rules.PageTopMargin = PAGE_MARGIN_UNITS;
    rules.PageTopMarginNarrow = PAGE_MARGIN_UNITS; // the one compact mode actually reads
    rules.PageBottomMargin = PAGE_MARGIN_UNITS;
  } catch {
    /* older OSMD without these rules — harmless */
  }
}

/**
 * What playback draws on the sheet — OSMD builds one cursor per entry here (see its
 * `enableOrDisableCursors`), and `osmd.cursor` is always the FIRST, so the line stays [0]:
 * it is the one the readers hit-test for a drag-to-seek and scroll the page by.
 *
 *   [0] the play LINE — type 1 = CursorType.ThinLeft, a thin vertical line at the play
 *       position rather than a highlight box.
 *   [1] the BAR the music is in — type 3 = CursorType.CurrentArea, which OSMD sizes to the
 *       whole current measure (its box x/width, the system's full staff height). A light-blue
 *       wash, so the player can see which bar is sounding without hunting for the line.
 *
 * follow:false on both — the caller turns the pages; OSMD's own follow calls scrollIntoView on
 * every cursor update and fights that logic.
 */
export const CURSOR_OPTIONS = [
  { type: 1, color: "#2563eb", alpha: 1, follow: false },
  { type: 3, color: "#93c5fd", alpha: 0.5, follow: false },
];

/**
 * z-index for the bar wash, one below the cursors' own (`Cursor.wantedZIndex` = "-2" for a
 * follow:false cursor). Both cursor images are absolutely-positioned children of the same
 * container at the same layer, so the one appended LAST — the wash — would paint over the
 * line and dull it. Re-asserted after every `show()`, which restores OSMD's default.
 */
const BAR_WASH_Z_INDEX = "-3";

/** Re-assert the cursor style. Like the margins, it must run after every `setOptions` —
 * see the guarded setOptions inside renderProgressively for why. */
export function applyCursorStyle(osmd: OpenSheetMusicDisplay): void {
  (osmd as unknown as { cursorsOptions: unknown }).cursorsOptions = CURSOR_OPTIONS;
}

/**
 * What a progress bar needs to animate through a render it cannot interrupt.
 *
 * `value` is the measured truth. But the whole-score pass is ONE synchronous OSMD call —
 * no thread to report from, no paint until it returns — so a bar fed only truth freezes
 * at ~20% and then jumps to 100%. `next`/`etaMs` say where the bar is headed and roughly
 * how long it has to get there, which is what makes a smooth (compositor-side) animation
 * possible across the blocking frame. See ui/SmoothBar.
 */
export interface RenderProgress {
  /** Measured progress, 0..1. Monotonic; 1 only when the score is fully drawn. */
  value: number;
  /** Where the NEXT update is expected to land (omitted = nothing more is coming). */
  next?: number;
  /** Expected ms until that update. Estimate, deliberately biased to over-run. */
  etaMs?: number;
}

/**
 * Rolling ms-per-measure of OSMD layout, and ms-per-KB of MusicXML parse — the two costs a
 * bar has to predict, since both are paid inside single blocking calls. Seeded with rough
 * phone-class guesses and re-calibrated from every real pass, so they're module-level: the
 * second score you open is estimated from the first, not from a constant.
 *
 * ponytail: crude EWMAs, deliberately. They only pace an animation — a bad estimate makes
 * the bar early or slow, never wrong (SmoothBar refuses to paint 100% off an estimate).
 */
let msPerMeasure = 1.5;
let msPerKb = 2.5;
const ewma = (prev: number, sample: number) =>
  Number.isFinite(sample) && sample > 0 ? prev * 0.6 + sample * 0.4 : prev;

/** How long `osmd.load(xml)` is likely to block for. */
export function estimateParseMs(xml: string): number {
  return Math.max(250, (xml.length / 1024) * msPerKb);
}

/** Feed a real parse back in, so the next score's estimate is calibrated to this device. */
export function recordParseMs(xml: string, ms: number): void {
  msPerKb = ewma(msPerKb, ms / Math.max(1, xml.length / 1024));
}

/** The final whole-score pass lays out every measure again and does more cross-page work
 * than a small window suggests; over-estimate it, so the bar crawls at the end (fine)
 * rather than parking at CREEP_MAX on a still-frozen screen (the thing we're fixing). */
const FULL_PASS_SLACK = 1.4;

export interface ProgressiveRender {
  /** Resolves once enough of the score is drawn to fill the viewport — the caller
   * drops the "Rendering…" spinner here, so the sheet is interactive fast even on a
   * huge piece. The rest keeps drawing in the background (see `complete`). */
  done: Promise<void>;
  /** Resolves once the WHOLE score has been drawn (background finish) — gates the
   * final geometry-exact decoration and anything that needs every measure laid out
   * (PNG export, seeking/cursor past the fold). Always resolves at/after `done`. */
  complete: Promise<void>;
  /** Abort an in-flight render and restore OSMD to draw the whole score next time. */
  cancel: () => void;
}

export interface ProgressiveOptions {
  /** Runs after every render pass — for decoration the caller keeps roughly in sync
   * as the score grows; the final, geometry-exact decoration belongs after `complete`. */
  onChunk?: () => void;
  /** Render progress for a loading bar on a big score: the measured fraction, plus where
   * the next update lands and how long it should take (the bar animates across the
   * blocking passes on that estimate — see RenderProgress / ui/SmoothBar). */
  onProgress?: (p: RenderProgress) => void;
  /** Stop after the viewport-fill pass — skip the whole-score background finish. For a
   * PREVIEW that only ever shows the first screen(s), so a huge piece never pays the
   * one big O(score) frame. `complete` resolves together with `done`. */
  previewOnly?: boolean;
  /** The scroll container (`.score-wrap`). Its visible height sizes the up-front
   * fill pass: we draw `FILL_SCREENS` of it, then finish the rest in the background.
   * Omitted (tests/SSR) → fall back to the window height, or 800px if headless. */
  viewportEl?: HTMLElement | null;
  /** The element OSMD draws into (`.score-host`) — the ONLY subtree whose <svg>s are
   * what this pass has laid out so far. The scroll container holds other svgs too:
   * ScoreView paints the instant-reopen snapshot (the previous render's whole page
   * set, `aria-hidden`) as a sibling of the host, so counting under `viewportEl`
   * would find the finished score already "drawn" at the first window. Omitted →
   * measured under `viewportEl`, for surfaces with nothing else in the wrap. */
  hostEl?: HTMLElement | null;
}

/**
 * Render `osmd` without freezing the UI for seconds on large scores — content first.
 *
 * OSMD's `render()` lays out and builds an ENTIRE measure range's SVG in one
 * synchronous pass; for a piece with thousands of notes a whole-score render is a
 * multi-second frame during which NOTHING responds (taps, buttons, scrolling),
 * because the page's single thread is busy the whole time. A single `render()`
 * can't be made async, but it CAN be told to draw only the first N measures, which
 * costs O(N). So we render in two phases:
 *
 *   1. Fill the viewport. Draw a few bars, yield a frame (so queued input and
 *      scrolling are serviced), widen the window, draw again — until the drawn
 *      notation is ~`FILL_SCREENS` tall. Windows double, so this costs ~2x one
 *      viewport-sized render, never the whole score. `done` resolves here and the
 *      caller drops the spinner: the sheet is on screen and interactive in a frame
 *      or two regardless of how long the piece is.
 *   2. Finish in the background. After a yield, draw the whole score in one pass so
 *      everything below the fold is laid out (needed for seeking, the playback
 *      cursor, and PNG export). This is the one unavoidable O(score) frame, but it
 *      now lands AFTER the user already has notation to read/scroll, instead of
 *      blocking a blank spinner — and we skip straight to the full pass rather than
 *      doubling through wasted intermediate windows. `complete` resolves here.
 *
 * Small scores (< PROGRESSIVE_MIN_MEASURES) render in a single pass and resolve
 * both promises at once. Cancel (unmount / new load / a zoom or resize render) is
 * synchronous and restores OSMD's draw-everything default, so the superseding
 * render isn't accidentally clipped to a partial window.
 */
export function renderProgressively(
  osmd: OpenSheetMusicDisplay,
  options: ProgressiveOptions | (() => void) = {},
): ProgressiveRender {
  // Back-compat: an earlier signature passed the onChunk callback directly as
  // the second argument; keep accepting it so existing callers don't break.
  const opts: ProgressiveOptions =
    typeof options === "function" ? { onChunk: options } : options;
  const { onChunk, onProgress, previewOnly, viewportEl, hostEl } = opts;
  let cancelled = false;

  /**
   * setOptions, minus the booby trap. OSMD's setOptions ends with:
   *
   *     options.cursorsOptions ? this.cursorsOptions = options.cursorsOptions
   *                            : this.cursorsOptions = [{ type: Standard, "#33e02f", … }]
   *
   * — so ANY call that omits cursorsOptions (ours only ever set drawUpToMeasureNumber)
   * silently throws the caller's cursor away and restores OSMD's default green highlight
   * box, with follow:true. `render()` rebuilds the cursor from cursorsOptions every time,
   * so one windowed render was enough to undo whatever cursor the viewer configured. Carry
   * it across. (The engraving rules survive these calls — only this one is clobbered.)
   */
  const setOptions = (o: Record<string, unknown>) => {
    const cursors = (osmd as unknown as { cursorsOptions?: unknown }).cursorsOptions;
    osmd.setOptions(o);
    if (cursors) (osmd as unknown as { cursorsOptions?: unknown }).cursorsOptions = cursors;
  };

  const drawAll = () => {
    try {
      setOptions({ drawUpToMeasureNumber: DRAW_ALL_MEASURES });
    } catch {
      /* options set during teardown — ignore */
    }
  };
  // SourceMeasures is the positional measure list; drawUpToMeasureNumber is 1-based
  // positional (it maps to MaxMeasureToDrawIndex = n - 1), so the count lines up.
  const total: number = (osmd as any).Sheet?.SourceMeasures?.length ?? 0;

  // How tall (px) we want the up-front pass to draw before handing off. Read live so
  // a late layout/font settle is reflected; falls back to the window (or 800px headless).
  const fillTargetPx = (): number => {
    const vh =
      (viewportEl?.clientHeight || 0) ||
      (typeof window !== "undefined" ? window.innerHeight : 0) ||
      800;
    return vh * FILL_SCREENS;
  };
  // Current drawn height: how much notation is laid out, in px, as if the pages were
  // stacked. OSMD emits one <svg> PER PAGE under the frozen A4 pagination the readers
  // use, and at the reading fit a page is at most about one viewport tall — so
  // measuring the FIRST svg alone, as this once did, could never reach a target of
  // 2.5 screens: `filled` stayed false, the window doubled 8→16→32→… until it passed
  // the measure count, and the cover stayed up for roughly a whole-score render
  // before the whole-score pass drew it all again. Summing every page's height is
  // the measurement the fill target actually means (a single continuous svg sums to
  // itself, so the preview and the inline surfaces are unchanged).
  //
  // Only OSMD's OWN pages count, which is why the sum runs under `hostEl` when the
  // caller has one and not the scroll wrap: on an instant reopen ScoreView paints the
  // cached full render — every page svg of the previous visit — beside the host
  // before this pass runs, and keeps it there until `done`. Summed under the wrap,
  // that snapshot alone clears 2.5 screens at the very first window, the fill stops
  // at 8 measures, the snapshot is dropped, and the reader shows eight measures and
  // blank pages for the whole of the blocking whole-score pass — the exact wait the
  // snapshot exists to hide. 0 when we can't measure (no element / headless) — then
  // the fill loop just runs to the cap and the background pass draws the rest, i.e.
  // it degrades to "draw a window, then all".
  const drawnHeightPx = (): number => {
    try {
      const svgs = (hostEl ?? viewportEl)?.querySelectorAll?.("svg");
      if (!svgs) return 0;
      let total = 0;
      for (const svg of Array.from(svgs)) total += svg.getBoundingClientRect().height;
      return total;
    } catch {
      return 0;
    }
  };

  let resolveDone!: () => void;
  let resolveComplete!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  const complete = new Promise<void>((r) => (resolveComplete = r));

  /** Measured fraction of the score drawn. Capped: only the final pass reports 1. */
  const drawn = (measures: number) => Math.min(0.95, total > 0 ? measures / total : 0.95);

  /** Time a render pass and fold its cost into the ms/measure estimate. */
  const timedRender = (measures: number): void => {
    const t0 = nowMs();
    osmd.render();
    msPerMeasure = ewma(msPerMeasure, (nowMs() - t0) / Math.max(1, measures));
  };

  const run = async (): Promise<void> => {
    if (total <= PROGRESSIVE_MIN_MEASURES) {
      timedRender(total); // one fast pass; no windowing, both phases land at once
      onProgress?.({ value: 1 });
      resolveDone();
      resolveComplete();
      return;
    }
    // Yield up front so the "Rendering…" spinner paints and any pending tap is
    // serviced before we start seizing frames.
    await nextFrame();
    try {
      // Phase 1 — fill the viewport (gates the spinner via `done`). A preview fills
      // ONE screen and stops; the reader fills FILL_SCREENS and finishes below.
      const targetPx = previewOnly
        ? viewportEl?.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 0) || 800
        : fillTargetPx();
      // Bound preview so a piece that can't be measured (0-height container) still can't
      // walk the window all the way up to a thousand-measure whole-score render.
      const maxSteps = previewOnly ? 5 : MAX_FILL_STEPS; // 5 doublings ⇒ ≤128 measures
      let upTo = PROGRESSIVE_FIRST_WINDOW;
      for (let step = 0; upTo < total && step < maxSteps; step++, upTo *= 2) {
        if (cancelled) return;
        setOptions({ drawUpToMeasureNumber: upTo });
        timedRender(upTo);
        onChunk?.();
        // Is this the last window before the whole-score pass? If so the next thing the
        // bar will hear about is completion — an O(score) frame it must animate across,
        // so hand it that target and the predicted duration now, while we still can.
        const filled = drawnHeightPx() >= targetPx;
        const last = filled || upTo * 2 >= total || step + 1 >= maxSteps;
        const nextMeasures = last ? total : upTo * 2;
        onProgress?.(
          previewOnly && last
            ? { value: drawn(upTo) } // a preview stops here — nothing more is coming
            : {
                value: drawn(upTo),
                next: last ? 1 : drawn(nextMeasures),
                etaMs: msPerMeasure * nextMeasures * (last ? FULL_PASS_SLACK : 1),
              },
        );
        if (filled) break; // enough on screen — hand off
        await nextFrame();
      }
      resolveDone(); // viewport is up; the caller can drop the spinner now
      if (previewOnly || cancelled) return; // preview stops at the first screen

      // Phase 2 — finish the whole score in the background, in one pass (no wasted
      // intermediate doublings; the viewport is already shown). Yield first so the
      // just-painted notation is interactive before this O(score) frame lands.
      await nextFrame();
      if (cancelled) return;
      drawAll();
      timedRender(total);
      onChunk?.();
      onProgress?.({ value: 1 });
    } finally {
      // Never leave a partial window set for the next render (zoom/resize/reload),
      // and unblock anyone awaiting either phase even if we bailed early/cancelled.
      // A preview deliberately stays clipped to its first screen, so it doesn't pay
      // a whole-score render on the next zoom.
      if (!previewOnly) drawAll();
      resolveDone();
      resolveComplete();
    }
  };

  run().catch(() => {
    if (!cancelled) {
      // Anything unexpected mid-render: fall back to one full render so the score
      // still shows rather than getting stuck at a partial window.
      try {
        drawAll();
        osmd.render();
      } catch {
        /* teardown — harmless */
      }
    }
    // Never leave an awaiter (loading spinner, export) hung on a thrown render.
    resolveDone();
    resolveComplete();
  });

  return {
    done,
    complete,
    cancel: () => {
      cancelled = true;
      // Mirror the `finally`: a PREVIEW must stay clipped to its first screen. Restoring
      // draw-everything here meant the next render on that instance (a zoom tap, a pinch,
      // a rotation) laid out the WHOLE score — the exact freeze previewOnly exists to
      // avoid, for a result that's clipped out of view anyway.
      if (!previewOnly) drawAll();
      resolveDone();
      resolveComplete();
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
 * Every position the cursor can stand on, in quarter-note beats, ascending: one per
 * vertical staff-entry container, i.e. per distinct onset written in the score (across
 * staves). Read off the SOURCE sheet rather than by walking the cursor's iterator —
 * walking it would drag the live cursor along, and its timestamps jump backwards at a
 * repeat, which a floor lookup cannot use. Cached per sheet: a score is walked once,
 * not once per frame.
 */
function cursorEntryBeats(osmd: OpenSheetMusicDisplay): number[] {
  const any = osmd as any;
  const sheet = any.Sheet;
  if (!sheet) return [];
  const cached = any.__tentacleEntries;
  if (cached && cached.sheet === sheet) return cached.beats as number[];
  const beats: number[] = [];
  for (const measure of sheet.SourceMeasures ?? []) {
    for (const container of measure?.VerticalSourceStaffEntryContainers ?? []) {
      const real = container?.getAbsoluteTimestamp?.()?.RealValue;
      if (typeof real === "number") beats.push(real * 4);
    }
  }
  any.__tentacleEntries = { sheet, beats };
  return beats;
}

/** The last entry at or before `beat` — the one that is SOUNDING there. */
function entryAtOrBefore(beats: number[], beat: number): number | undefined {
  let lo = 0;
  let hi = beats.length - 1;
  let found: number | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] <= beat + 1e-3) {
      found = beats[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Re-draw the extra cursors (the bar wash) wherever the line just landed.
 *
 * Each OSMD cursor owns an iterator, and walking a second one per placement would pay the whole
 * entry walk above twice for no new information — the wash marks the bar the LINE is standing
 * in, nothing else. So they SHARE the primary's iterator object, the same handover OSMD itself
 * does when it restores a cursor across a re-render (`enableOrDisableCursors`). `update()` only
 * reads it (its EndReached/FrontReached branches step and step back), so the two cannot drift.
 *
 * Re-assigned on every placement rather than once, because a backward seek calls `reset()` on
 * the primary and that swaps in a FRESH iterator — a reference taken earlier would then be left
 * pointing at the abandoned walk, and the wash would stick to the bar it was on.
 */
function syncExtraCursors(osmd: OpenSheetMusicDisplay, primary: any): void {
  const cursors: any[] = (osmd as any).cursors ?? [];
  const iterator = primary.Iterator ?? primary.iterator;
  for (let i = 1; i < cursors.length; i++) {
    const extra = cursors[i];
    if (!extra || extra === primary) continue;
    if (iterator) extra.iterator = iterator;
    extra.show(); // sets hidden=false, then draws at the shared position
    const el: HTMLElement | undefined = extra.cursorElement;
    if (el) el.style.zIndex = BAR_WASH_Z_INDEX; // after show(): its adjustToBackgroundColor resets it
  }
}

/**
 * Position OSMD's playback cursor (the vertical line) at a beat — quarter notes
 * from the top, the unit the scoring timeline uses. OSMD's iterator timestamps
 * are in whole notes, so beat = RealValue * 4. Best-effort across OSMD versions.
 *
 * Shared by ScoreView (live-play follow + seek) and AnnotatedScore (recording-
 * playback follow). It continues forward from the last placement so advancing
 * the cursor per frame stays O(notes) overall, rewinding only on a backward seek.
 *
 * The beat may advance CONTINUOUSLY (playback ticks ~30×/sec) and lands on the entry
 * the score has AT OR BEFORE it — which is what finally puts the line on the far side
 * of a tie. A tie is one sustained sound written as two noteheads, and the timeline the
 * players drive this from has already merged the pair into a single long note (the
 * server's `stripTies`), so a caller feeding note onsets can only ever name the FIRST
 * of them and the line parks there for the whole sustain. The score itself still has
 * the continuation as an entry of its own, so a beat that simply keeps counting walks
 * onto it and the line moves with the sound.
 *
 * The floor is what makes a continuous beat usable: the iterator can only be advanced
 * to the first entry at or AFTER a timestamp, so feeding it a beat that has left the
 * note it is on would run the line ahead of the music, jumping to the next note the
 * instant the current one started. Callers passing exact note onsets are unaffected —
 * flooring an onset returns the onset.
 */
export function placeCursorAtBeat(
  osmd: OpenSheetMusicDisplay,
  beat: number,
  scroll: boolean,
): void {
  try {
    const cursor = (osmd as any).cursor;
    if (!cursor) return;
    // Where the line belongs: the score entry this beat is sounding. Falls back to the raw
    // beat before the first entry, or when the sheet cannot be read (an OSMD build without
    // source measures) — which is exactly the old behaviour.
    const target = entryAtOrBefore(cursorEntryBeats(osmd), beat) ?? beat;
    const lastBeat: number | undefined = cursor.__tentacleBeat;
    const it0 = cursor.Iterator ?? cursor.iterator;
    if (lastBeat === undefined || target < lastBeat || !it0 || it0.EndReached) {
      cursor.reset();
    }
    const it = cursor.Iterator ?? cursor.iterator;
    while (it && !it.EndReached && (it.currentTimeStamp?.RealValue ?? 0) * 4 < target - 1e-3) {
      it.moveToNext();
    }
    cursor.__tentacleBeat = target;
    // Redraw only when the line actually has somewhere new to be. The cursor sits on an
    // ENTRY, not on the raw beat, so between two entries there is nothing to move: a beat
    // ticking 30×/sec then costs one timestamp comparison and no DOM at all, and the
    // follow-scroll fires once per entry rather than every frame. Anything that could have
    // invalidated the drawing — a `render()` rebuilding the element, a detach, a `hide()` —
    // is caught by re-checking the element we drew last, so a re-place after a re-render
    // still repaints even when the beat has not moved.
    const entry = it ? (it.currentTimeStamp?.RealValue ?? 0) * 4 : undefined;
    const drawn: HTMLElement | undefined = cursor.__tentacleEl;
    const placed =
      entry !== undefined &&
      entry === cursor.__tentacleEntry &&
      !!drawn &&
      drawn === cursor.cursorElement &&
      drawn.isConnected !== false;
    if (placed) return;
    cursor.__tentacleEntry = entry;
    cursor.update();
    cursor.show();
    const el: HTMLElement | undefined = cursor.cursorElement;
    cursor.__tentacleEl = el;
    if (el) {
      el.style.touchAction = "none";
      el.style.cursor = "ew-resize";
      if (scroll) el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    // The wash follows the line, so it costs DOM work only when the line itself moved —
    // everything above already returned for a beat that is still on the same entry.
    syncExtraCursors(osmd, cursor);
  } catch {
    /* cursor is decorative — never break rendering over it */
  }
}

/** Hide OSMD's playback cursors — the line AND the bar wash (best-effort; safe across versions). */
export function hideCursor(osmd: OpenSheetMusicDisplay): void {
  try {
    const cursor = (osmd as any).cursor;
    cursor?.hide();
    // Every cursor, not just the primary: a stopped transport must leave no bar highlighted.
    for (const extra of ((osmd as any).cursors ?? []) as any[]) extra?.hide?.();
    if (cursor) {
      cursor.__tentacleBeat = undefined;
      // A hidden line is no longer drawn where the memo says it is — clear it, or the next
      // placement at the same entry would take itself for done and never `show()` again.
      cursor.__tentacleEntry = undefined;
      cursor.__tentacleEl = undefined;
    }
  } catch {
    /* decorative — ignore */
  }
}
