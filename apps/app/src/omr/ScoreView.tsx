import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import {
  defaultZoom,
  fitZoomFor,
  hideCursor,
  placeCursorAtBeat,
  renderProgressively,
  useOsmdResize,
  usePinchZoom,
  type ProgressiveRender,
} from "../ui/osmdView.ts";
import { beatAtPoint } from "../ui/osmdGeom.ts";
import { readPersistedXml, writePersistedXml } from "./xmlStore.ts";
import { useDownloads } from "../state/useDownloads.ts";

interface Overlay {
  left: number;
  top: number;
  width: number;
  height: number;
  measure: number;
}

interface ScoreViewProps {
  /** Absolute URL of the MusicXML to render. */
  musicXmlUrl?: string;
  /** Raw MusicXML to render directly (e.g. a generated scale). Takes precedence. */
  musicXml?: string;
  /** music21 measure numbers the pipeline flagged for review (1-based). */
  flaggedMeasures?: number[];
  /**
   * Playback position to mark with OSMD's cursor line, in quarter-note beats from
   * the top of the piece (the unit `ExpectedNote.beat_start` uses). null/undefined
   * hides the line.
   */
  cursorBeat?: number | null;
  /**
   * Seek: tap anywhere on the notation (or drag the cursor line itself) to call
   * this with the beat that was landed on. Omit to disable seeking.
   */
  onSeekBeat?: (beat: number) => void;
  /**
   * Auto-fit the engraving to fill the available section instead of holding the
   * manual zoom. Turned on while a piece plays live (the notation takes over the
   * screen — `.live-stage`): the sheet scales up so a short etude is readable rather
   * than sitting tiny at the top. We scale to fill the section's LIMITING dimension —
   * for a short one-line scale that's the width, so it spreads across the screen as a
   * single readable line instead of being blown up until OSMD wraps it into cramped
   * multi-line just to fill the height; for taller content the height bounds it. The
   * pre-fit zoom is restored when this turns back off (the run ends). Long scores that
   * already overflow at their zoom are left alone and scroll, cursor-followed.
   */
  autoFit?: boolean;
  /**
   * Render only the first screen and never scroll — a lightweight PREVIEW that never
   * pays the whole-score layout (the freeze on a thousand-measure piece). Shows a
   * "open full screen" hint; `onRequestFullscreen` wires the hint to the reader.
   */
  previewOnly?: boolean;
  onRequestFullscreen?: () => void;
}

// Stable default so callers passing nothing don't churn the load effect.
const NO_FLAGS: number[] = [];

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.2;
// Phones start further out — the desktop default oversizes the engraving there.
const DEFAULT_ZOOM = defaultZoom(0.5, 0.35);
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

// Auto-fit (live stage) can zoom past the manual MAX so a tiny score (a one-octave
// scale, 2-bar Twinkle) grows large enough to spread across the screen — its own
// ceiling and clamp. FIT_MAX_STEPS bounds the proportional scale-to-fit passes,
// FIT_BISECT_STEPS the refine passes that settle on the largest zoom that fits
// without scrolling if a jump overshoots; both only multiply for the short scores
// that are cheap to lay out (a long score that already overflows stops at once).
const FIT_MAX_ZOOM = 4.0;
const FIT_MAX_STEPS = 6;
const FIT_BISECT_STEPS = 4;
const clampFit = (z: number) =>
  Math.min(FIT_MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

// A single OSMD render can momentarily fail or come out empty during the live-stage
// takeover — an over-aggressive auto-fit zoom can make OSMD draw into a pathologically
// narrow page (page-units = containerPx / zoom / 10 shrinks as zoom grows) and clear
// the canvas without redrawing, or the section may not have finished laying out yet.
// `render()` clears the SVG up front, so a failed pass leaves a BLANK sheet that
// nothing re-draws — only the playback cursor keeps moving over it (its position comes
// from OSMD's in-memory layout, which survives). Rather than freeze on that blank, the
// viewer re-runs the layout on the next few frames; this bounds the retries so a
// genuinely un-renderable score can't loop forever.
const RENDER_MAX_RETRIES = 10;

/**
 * Cache fetched MusicXML by URL so re-opening a score (or remounting after a
 * zoom/navigation change) skips the network round-trip and re-download. Failed
 * fetches are evicted so a later attempt can retry. LRU-bounded: big scores are
 * multi-MB strings and a browse session would otherwise grow this forever.
 *
 * Backed by a durable Cache Storage tier (xmlStore) so a score the player has
 * already viewed renders from disk on the next app launch — the server only ever
 * parses and serves it once.
 */
const xmlCache = new Map<string, Promise<string>>();
const XML_CACHE_MAX = 20;
function loadMusicXml(url: string): Promise<string> {
  let pending = xmlCache.get(url);
  if (pending) {
    // Refresh recency (Map preserves insertion order — oldest is first).
    xmlCache.delete(url);
    xmlCache.set(url, pending);
    return pending;
  }
  pending = (async () => {
    const persisted = await readPersistedXml(url);
    if (persisted != null) return persisted;
    // Downloaded-for-offline pieces live in a non-evicting bucket keyed by URL —
    // consult it before the network so a saved piece opens offline (and never
    // silently loses its "downloaded" guarantee to LRU eviction of the view cache).
    const pinned = await useDownloads.getState().pinnedXml(url);
    if (pinned != null) return pinned;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`could not load MusicXML (${r.status})`);
    const text = await r.text();
    void writePersistedXml(url, text); // persist for future launches (fire-and-forget)
    return text;
  })();
  pending.catch(() => xmlCache.delete(url));
  xmlCache.set(url, pending);
  if (xmlCache.size > XML_CACHE_MAX) {
    const oldest = xmlCache.keys().next().value;
    if (oldest !== undefined) xmlCache.delete(oldest);
  }
  return pending;
}

/**
 * Cache the RENDERED sheet (OSMD's SVG markup) by URL, so reopening a score paints
 * instantly instead of re-parsing + re-laying-out on the phone (the ~1-2s "rerender").
 * Visual only: OSMD still spins up behind the snapshot to restore interactivity
 * (tap-a-note, cursor), then we drop it. A stale zoom/width is corrected by the live
 * render a beat later. LRU-bounded — rendered SVGs are large.
 */
const renderCache = new Map<string, string>();
const RENDER_CACHE_MAX = 20;
function cacheRender(key: string, svg: string): void {
  renderCache.delete(key);
  renderCache.set(key, svg);
  if (renderCache.size > RENDER_CACHE_MAX) {
    const oldest = renderCache.keys().next().value;
    if (oldest !== undefined) renderCache.delete(oldest);
  }
}

/**
 * Renders MusicXML with OpenSheetMusicDisplay, with zoom controls and an overlay
 * highlight on flagged measures (callers may pass []).
 * Highlighting is best-effort from OSMD geometry; the page renders on a white
 * canvas regardless of app theme so notation stays legible.
 *
 * With `cursorBeat`/`onSeekBeat` it also shows a playback line and lets the user
 * tap the sheet (or drag the line) to seek.
 */
export function ScoreView({
  musicXmlUrl,
  musicXml,
  flaggedMeasures = NO_FLAGS,
  cursorBeat,
  onSeekBeat,
  autoFit = false,
  previewOnly = false,
  onRequestFullscreen,
}: ScoreViewProps) {
  // Content key (not array identity) so an inline `flaggedMeasures={[]}` from a
  // parent that re-renders every frame (e.g. during live play) doesn't reload OSMD.
  const flaggedKey = flaggedMeasures.join(",");
  const hostRef = useRef<HTMLDivElement>(null);
  const snapshotRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  const [overlays, setOverlays] = useState<Overlay[]>([]);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Latest props/state as refs, so the one render path below can stay stable
  // (identity-wise) and be shared by load, zoom and resize without re-wiring.
  const zoomRef = useRef(zoom);
  const flaggedRef = useRef(flaggedMeasures);
  flaggedRef.current = flaggedMeasures;
  const cursorBeatRef = useRef(cursorBeat);
  cursorBeatRef.current = cursorBeat;
  // Host width the sheet was last laid out for — lets the resize handler skip
  // re-renders when the width is back unchanged (rotate → rotate back).
  const renderedWidthRef = useRef(-1);
  // In-flight progressive (chunked) render of the initial load, so a zoom/resize
  // render or an unmount can supersede it instead of racing it.
  const progressiveRef = useRef<ProgressiveRender | null>(null);
  // Auto-fit (live stage): read live so the resize handler picks the fit path, and
  // remember the manual zoom from before the stage so it can be restored after.
  const autoFitRef = useRef(autoFit);
  const prevAutoFitRef = useRef(autoFit);
  const preFitZoomRef = useRef<number | null>(null);

  // Self-healing render retry. A render that throws or comes out empty leaves a blank
  // sheet that only the moving cursor sits on (see RENDER_MAX_RETRIES) — nothing
  // re-draws it, because the per-frame cursor updates don't re-render. When that
  // happens we re-run the layout on a later frame (bounded), so a transient bad layout
  // during the stage takeover heals instead of sticking blank.
  const renderRetryRef = useRef<{ raf: number; tries: number } | null>(null);
  // Latest relayout (fit-or-plain), read by the retry below so it doesn't capture a
  // stale closure or create a dependency cycle with the render callbacks.
  const relayoutRef = useRef<() => void>(() => {});

  /** Has OSMD actually drawn notation into the host — a sized SVG — as opposed to a
   * cleared/degenerate render that shows as a blank sheet? */
  const hasRenderedContent = useCallback((): boolean => {
    const svg = hostRef.current?.querySelector("svg");
    if (!svg) return false;
    const r = svg.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }, []);

  const clearRetry = useCallback(() => {
    if (renderRetryRef.current) cancelAnimationFrame(renderRetryRef.current.raf);
    renderRetryRef.current = null;
  }, []);

  /** Re-run the layout on the next frame after a blank/failed render, up to
   * RENDER_MAX_RETRIES times — enough frames for the stage layout to settle or a
   * transient OSMD failure to clear, without ever looping forever. */
  const scheduleRetry = useCallback(() => {
    const prev = renderRetryRef.current;
    const tries = (prev?.tries ?? 0) + 1;
    if (prev) cancelAnimationFrame(prev.raf);
    if (tries > RENDER_MAX_RETRIES) {
      renderRetryRef.current = null; // gave it enough frames; keep the last good paint
      return;
    }
    const raf = requestAnimationFrame(() => relayoutRef.current());
    renderRetryRef.current = { raf, tries };
  }, []);

  /** Geometry-dependent decoration applied after any render: flag overlays + the
   * cursor line. Both read OSMD's laid-out geometry, so they must run post-render. */
  const decorate = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;
    renderedWidthRef.current = host.clientWidth;
    setOverlays(computeOverlays(osmd, flaggedRef.current));
    if (cursorBeatRef.current != null) placeCursorAtBeat(osmd, cursorBeatRef.current, false);
  }, []);

  /** The single synchronous OSMD render path (zoom, resize): layout at the current
   * zoom, then re-derive everything that depends on geometry. Supersedes any
   * in-flight progressive load render so the two don't fight over the canvas. */
  const renderSheet = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host || !loadedRef.current) return;
    progressiveRef.current?.cancel();
    progressiveRef.current = null;
    let ok = false;
    try {
      osmd.zoom = zoomRef.current;
      osmd.render();
      ok = true;
    } catch {
      // a render during teardown is harmless; fall through to the blank-guard
    }
    // A render that threw or came out empty (a cleared SVG) would otherwise leave a
    // blank sheet that nothing re-draws — retry on a later frame so a transient bad
    // layout (e.g. mid stage transition) heals instead of sticking blank.
    if (!ok || !hasRenderedContent()) {
      scheduleRetry();
      return;
    }
    clearRetry();
    decorate();
  }, [decorate, hasRenderedContent, scheduleRetry, clearRetry]);

  /** Scale the engraving up to spread across the section it's in (live stage).
   * Grow the zoom (driven by the height slack — see nextFitZoom) until the drawn
   * notation is about to overflow EITHER dimension, then binary-search back to the
   * largest zoom that still fits both without scrolling. The width bound is what
   * lets a 2-bar piece blow up to fill the screen (its one short system can't wrap,
   * so height alone would never stop it short of comically huge); the height bound
   * stops a taller score. Only ever ENLARGES — a score that already overflows at
   * its entry zoom is long, so we leave it and it scrolls, cursor-followed, as
   * before. Synchronous re-renders, but bounded and only multiplied for the short
   * scores that are cheap to lay out (a long one stops on the first measurement). */
  const fitToSection = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    const wrap = wrapRef.current;
    if (!osmd || !host || !wrap || !loadedRef.current) return;
    progressiveRef.current?.cancel();
    progressiveRef.current = null;
    const cs = window.getComputedStyle(wrap);
    const availH =
      wrap.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    const availW =
      wrap.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    if (availH <= 0 || availW <= 0) {
      // The stage section isn't laid out yet (its flex/animation hasn't settled).
      // Retry on a later frame instead of rendering against a zero-size container,
      // which OSMD would draw blank.
      scheduleRetry();
      return;
    }

    let renderedZ = NaN;
    // Render at `z` and return the drawn notation's size (px), or null on a failed or
    // degenerate render. `renderedZ` is reset to NaN up front (the canvas is about to
    // change) and set back to `z` ONLY after a good render — so a later throw/empty
    // pass leaves it NaN and the final settle below knows the canvas no longer matches
    // any zoom and must be redrawn. Without this, an over-aggressive zoom that makes
    // OSMD clear-then-fail kept `renderedZ === best`, the settle skipped its redraw,
    // and the sheet froze blank with only the cursor moving. A 2px slack absorbs
    // sub-pixel rounding at the boundary.
    const measure = (z: number): { h: number; w: number } | null => {
      renderedZ = NaN;
      osmd.zoom = z;
      try {
        osmd.render();
      } catch {
        return null; // failed render (e.g. a pathologically narrow page at high zoom)
      }
      const r = host.querySelector("svg")?.getBoundingClientRect();
      // Treat a cleared/empty SVG (zero-size) as a failed measurement, so a blank
      // render can never be chosen as the "best fit" and frozen on screen.
      if (!r || r.width <= 1 || r.height <= 1) return null;
      renderedZ = z;
      return { h: r.height, w: r.width };
    };
    const fits = (m: { h: number; w: number }) => m.h <= availH + 2 && m.w <= availW + 2;

    let z = clampFit(zoomRef.current);
    let m = measure(z);
    if (!m) {
      scheduleRetry(); // first fit render failed mid-transition — try again next frame
      return;
    }
    // Already overflowing at the entry zoom → a long score: keep its zoom, it
    // scrolls. (Place the cursor; the stage layout may have shifted geometry.)
    if (!fits(m)) {
      clearRetry();
      zoomRef.current = z;
      setZoom(z);
      decorate();
      return;
    }

    // Scale toward filling the section's LIMITING dimension (width for a short
    // single-line scale, height for taller content). One proportional jump usually
    // lands it; if a jump overshoots because the higher zoom made OSMD reflow the
    // score onto more lines, bisect back to the largest zoom that still fits both.
    let best = z;
    for (let step = 0; step < FIT_MAX_STEPS; step++) {
      const target = fitZoomFor(z, m.w, m.h, availW, availH, MIN_ZOOM, FIT_MAX_ZOOM);
      if (target == null) break; // already fills the section, or converged / at the ceiling
      const mt = measure(target);
      if (!mt) break; // failed/degenerate render at this zoom — keep the last good fit
      if (fits(mt)) {
        best = target;
        z = target;
        m = mt;
        continue; // a reflow may have freed slack — try to use it on the next pass
      }
      // Overshot: the jump reflowed the score past the section. Bisect between the
      // last fitting zoom and this overflowing one for the largest that still fits.
      let lo = best;
      let hi = target;
      for (let i = 0; i < FIT_BISECT_STEPS && hi - lo > 0.02; i++) {
        const mid = clampFit((lo + hi) / 2);
        if (mid <= lo || mid >= hi) break;
        const mm = measure(mid);
        if (mm && fits(mm)) {
          lo = mid;
          best = mid;
        } else {
          hi = mid;
        }
      }
      break;
    }

    // Settle on the chosen zoom. If the canvas doesn't already reflect `best` (the
    // growth loop's last pass failed/overshot and left it NaN), redraw at `best`; if
    // that draw also fails or comes out blank, retry on a later frame rather than
    // leaving the sheet empty under a moving cursor.
    if (renderedZ !== best && !measure(best)) {
      scheduleRetry();
      return;
    }
    if (!hasRenderedContent()) {
      scheduleRetry();
      return;
    }
    clearRetry();
    zoomRef.current = best;
    setZoom(best);
    decorate();
  }, [decorate, hasRenderedContent, scheduleRetry, clearRetry]);

  // Re-layout once per settled width change (rotation, split-screen) instead of
  // OSMD's autoResize, which re-rendered the whole score per resize burst and
  // froze playback for seconds on phones. Width unchanged → no work at all. On the
  // live stage we re-fit instead of a plain re-render so a rotation refills the
  // section.
  const relayout = useCallback(() => {
    if (autoFitRef.current) fitToSection();
    else renderSheet();
  }, [fitToSection, renderSheet]);
  // Keep the retry pointed at the current layout fn (no stale closure / dep cycle).
  relayoutRef.current = relayout;
  useOsmdResize(hostRef, renderedWidthRef, relayout);

  // Drop any pending render retry on unmount so it never fires against a torn-down host.
  useEffect(() => clearRetry, [clearRetry]);

  // Enter/leave the live stage: fit the sheet to the (now much taller) section when
  // `autoFit` turns on, and restore the manual zoom when it turns off. Also re-runs
  // when `loading` clears, so a piece that opens already on the stage fits as soon
  // as it's laid out. The width-change resize path handles fits triggered by
  // rotation; this one handles the stage toggle, which often changes only height.
  useEffect(() => {
    const wasFit = prevAutoFitRef.current;
    prevAutoFitRef.current = autoFit;
    autoFitRef.current = autoFit;
    if (!loadedRef.current || loading) return;
    if (autoFit) {
      if (!wasFit) preFitZoomRef.current = zoomRef.current; // remember to restore later
      fitToSection();
    } else if (wasFit) {
      const z = preFitZoomRef.current ?? DEFAULT_ZOOM;
      preFitZoomRef.current = null;
      if (z !== zoomRef.current) {
        zoomRef.current = z;
        setZoom(z);
      }
      renderSheet();
    }
  }, [autoFit, loading, fitToSection, renderSheet]);

  // ---- playback cursor line + tap/drag-to-seek -------------------------------
  const seekDragRef = useRef<{ pointerId: number; beat: number | null } | null>(null);
  const suppressClickRef = useRef(false);

  // Place/hide the line whenever the beat (or zoom/load, which move geometry) changes.
  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !loadedRef.current || loading) return;
    if (cursorBeat == null) {
      hideCursor(osmd);
      return;
    }
    placeCursorAtBeat(osmd, cursorBeat, true);
  }, [cursorBeat, zoom, loading]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onSeekBeat || loading || pinch.activeRef.current) return;
    // Only a grab ON (near) the cursor line starts a drag — anywhere else must
    // keep scrolling the sheet. Taps elsewhere seek via the click handler.
    const el: HTMLElement | undefined = (osmdRef.current as any)?.cursor?.cursorElement;
    if (!el || el.style.display === "none") return;
    const r = el.getBoundingClientRect();
    if (
      e.clientX < r.left - 22 || e.clientX > r.right + 22 ||
      e.clientY < r.top - 10 || e.clientY > r.bottom + 10
    ) {
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    seekDragRef.current = { pointerId: e.pointerId, beat: null };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = seekDragRef.current;
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!drag || e.pointerId !== drag.pointerId || !osmd || !host) return;
    const beat = beatAtPoint(osmd, host, e.clientX, e.clientY);
    if (beat != null) {
      drag.beat = beat;
      placeCursorAtBeat(osmd, beat, false); // live line preview while dragging
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = seekDragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    seekDragRef.current = null;
    suppressClickRef.current = true; // the up also fires a click — swallow it
    if (drag.beat != null) onSeekBeat?.(drag.beat);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeekBeat || loading || !loadedRef.current || pinch.activeRef.current) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;
    const beat = beatAtPoint(osmd, host, e.clientX, e.clientY);
    if (beat != null) onSeekBeat(beat);
  };

  const changeZoom = useCallback(
    (next: number) => {
      const z = clampZoom(next);
      setZoom(z);
      zoomRef.current = z;
      renderSheet();
    },
    [renderSheet],
  );

  // Two-finger pinch to zoom the sheet (commits one re-render at gesture end). A
  // starting pinch cancels any in-progress tap-to-seek so the two don't collide.
  const pinch = usePinchZoom(wrapRef, hostRef, {
    getZoom: () => zoomRef.current,
    commit: changeZoom,
    min: MIN_ZOOM,
    max: MAX_ZOOM,
    // Cancel any nascent seek-drag. We do NOT set suppressClickRef here: a two-finger
    // pinch emits no synthesized click to swallow (handleClick already bails while
    // pinch.activeRef is set), and a sticky flag would outlive its one expected click
    // and silently eat the next genuine tap-to-seek.
    onStart: () => {
      seekDragRef.current = null;
    },
  });

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;

    setLoading(true);
    setError(null);
    setOverlays([]);
    loadedRef.current = false;

    // Instant reopen: if we've rendered this exact score before, paint the cached SVG
    // now (a non-interactive overlay) so there's no blank redraw wait. OSMD still loads
    // below to restore interactivity, then we drop the snapshot (see prog.done).
    const snapKey = musicXmlUrl ?? null;
    if (snapKey && snapshotRef.current) {
      const snap = renderCache.get(snapKey);
      snapshotRef.current.innerHTML = snap ?? "";
      if (snap) setLoading(false); // the user already sees the sheet — skip the spinner
    }

    const osmd =
      osmdRef.current ??
      new OpenSheetMusicDisplay(host, {
        // autoResize off: useOsmdResize above re-lays-out once per real width
        // change, instead of a full render per resize event (and one more right
        // after load) — the main cost behind slow loads and rotation freezes.
        autoResize: false,
        backend: "svg",
        drawingParameters: "compact",
        drawTitle: false,
        // type 1 = ThinLeft — a thin vertical LINE at the play position, not a highlight.
        cursorsOptions: [{ type: 1, color: "#2563eb", alpha: 1, follow: false }],
      });
    osmdRef.current = osmd;

    (async () => {
      try {
        // Raw MusicXML (a generated scale) renders directly; otherwise fetch the URL.
        const xml = musicXml ?? (musicXmlUrl ? await loadMusicXml(musicXmlUrl) : "");
        if (!xml) throw new Error("no MusicXML source provided");
        if (cancelled) return;
        await osmd.load(xml);
        if (cancelled) return;
        loadedRef.current = true;
        // Apply the current zoom BEFORE the first render. OSMD defaults to zoom 1.0,
        // and its line width in engraving units is containerPx / zoom / 10 — at 1.0 on
        // a phone that's a ~40-unit line, far too narrow, so measures overflow and
        // noteheads clump. Setting the real zoom here (what renderSheet does for
        // zoom/resize) makes the initial render lay out correctly instead of only
        // snapping into place on the first manual zoom.
        osmd.zoom = zoomRef.current;
        // Content first: draw enough to fill the viewport, drop the spinner and let
        // the user read/scroll, then finish the rest of the score in the background.
        // On a thousand-note piece this makes the sheet interactive in a frame or two
        // instead of after a multi-second whole-score layout.
        const prog = renderProgressively(osmd, { viewportEl: wrapRef.current, previewOnly });
        progressiveRef.current = prog;
        await prog.done;
        if (cancelled) return;
        setLoading(false);
        decorate();
        // Live render is up — drop the instant snapshot so taps reach the real sheet.
        if (snapshotRef.current) snapshotRef.current.innerHTML = "";
        // Preview stops here — it never renders the whole score, so there's nothing to
        // finish and its clipped SVG must not poison the full-render cache.
        if (previewOnly) return;
        await prog.complete; // background finish — everything below the fold lays out
        if (cancelled) return;
        progressiveRef.current = null;
        // Cache the finished SVG so the next open of this score paints instantly.
        if (snapKey) cacheRender(snapKey, host.innerHTML);
        decorate(); // re-decorate now the full score's geometry is settled
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      progressiveRef.current?.cancel();
      progressiveRef.current = null;
    };
    // zoom intentionally excluded — zoom changes go through changeZoom (no reload).
    // flaggedKey (content) instead of the array identity avoids reload-per-frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicXmlUrl, musicXml, flaggedKey]);

  return (
    <div className="score-viewer">
      <div className="score-toolbar">
        <button
          className="zoom-btn"
          onClick={() => changeZoom(zoom - ZOOM_STEP)}
          disabled={loading || zoom <= MIN_ZOOM}
          aria-label="Zoom out"
        >
          −
        </button>
        <span className="zoom-level mono">{Math.round(zoom * 100)}%</span>
        <button
          className="zoom-btn"
          onClick={() => changeZoom(zoom + ZOOM_STEP)}
          disabled={loading || zoom >= MAX_ZOOM}
          aria-label="Zoom in"
        >
          +
        </button>
        <button
          className="text-btn"
          onClick={() => changeZoom(DEFAULT_ZOOM)}
          disabled={loading || zoom === DEFAULT_ZOOM}
        >
          Reset
        </button>
      </div>

      <div
        className="score-wrap"
        ref={wrapRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => (seekDragRef.current = null)}
        onClick={handleClick}
        style={{
          ...(onSeekBeat ? { cursor: "pointer" } : {}),
          // Preview: clip to the first screen and don't scroll — reading the whole
          // (possibly huge) piece happens in full screen, which won't freeze browsing.
          ...(previewOnly ? { overflow: "hidden", maxHeight: "42vh" } : {}),
        }}
        title={onSeekBeat ? "Tap a note to listen from there; drag the line to seek" : undefined}
      >
        {loading && (
          <div className="omr-status">
            <span className="spinner" /> Rendering notation…
          </div>
        )}
        {error && <p className="status-bad mono">Could not render score: {error}</p>}
        <div className="score-host" ref={hostRef} />
        {previewOnly && !loading && !error && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRequestFullscreen?.();
            }}
            style={previewHintStyle}
          >
            ⛶ Preview — open full screen to read the whole piece
          </button>
        )}
        {/* Instant-reopen snapshot of the last render (see renderCache). pointer-events
            none so taps pass through to the real sheet; ponytail: top-anchored, doesn't
            scroll during the ~1s rehydrate, but the live render replaces it first. */}
        <div
          ref={snapshotRef}
          aria-hidden
          style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }}
        />
        {overlays.map((o) => (
          <div
            key={o.measure}
            className="score-flag"
            title={`Measure ${o.measure} — flagged for review`}
            style={{ left: o.left, top: o.top, width: o.width, height: o.height }}
          />
        ))}
      </div>
    </div>
  );
}

const previewHintStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  width: "100%",
  border: "none",
  padding: "22px 12px 10px",
  background: "linear-gradient(to top, rgba(0,0,0,0.78), rgba(0,0,0,0))",
  color: "#fff",
  fontSize: "0.8rem",
  fontWeight: 600,
  textAlign: "center",
  cursor: "pointer",
};

/** Read OSMD's per-measure geometry and turn flagged measures into pixel rects. */
function computeOverlays(osmd: OpenSheetMusicDisplay, flagged: number[]): Overlay[] {
  if (!flagged.length) return [];
  const wanted = new Set(flagged);
  const out: Overlay[] = [];
  try {
    // 1 OSMD unit -> px, including the current zoom (the SVG scales by zoom).
    const unit = ((osmd as any).EngravingRules?.UnitInPixels ?? 10) * ((osmd as any).zoom ?? 1);
    const list: any[][] = (osmd as any).GraphicSheet?.MeasureList ?? [];
    for (const perStaff of list) {
      for (const gm of perStaff) {
        if (!gm) continue;
        const num: number | undefined = gm.MeasureNumber ?? gm.parentSourceMeasure?.MeasureNumber;
        if (num == null || !wanted.has(num)) continue;
        const bb = gm.PositionAndShape;
        if (!bb) continue;
        const pos = bb.AbsolutePosition;
        const size = bb.Size ?? bb.BoundingRectangle;
        if (!pos || !size) continue;
        out.push({
          measure: num,
          left: pos.x * unit,
          top: pos.y * unit,
          width: (size.width ?? size.Width ?? 0) * unit,
          height: (size.height ?? size.Height ?? 0) * unit,
        });
        break;
      }
    }
  } catch {
    return [];
  }
  return out;
}
