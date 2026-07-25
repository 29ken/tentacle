/**
 * PARALLEL per-page reader (Phase 1 — READING ONLY): every user-defined page rendered at its OWN
 * note size, so an 8-measure page fills itself with BIG notes and a 15-measure page fills itself
 * with small ones, while the user's exact page turns are kept.
 *
 * WHY A SECOND READER AND NOT A FLAG ON `ScoreView`. `ScoreView` is ONE frozen engraving zoomed by
 * a transform — its whole design is that the score is laid out once and never re-flows on zoom. A
 * single OSMD render has ONE note size for the whole piece (OSMD justifies every system to the full
 * page width, so a sparse page comes out full-width-but-SHORT, never small-and-centred — CSS cannot
 * fake bigger notes on it). Per-page sizing therefore needs N SEPARATE renders — one measure-range
 * slice per page, each at its own unit-width — which is a different pipeline, not a mode of the
 * existing one. Building it PARALLEL keeps the device-proven reader untouched (this is reached
 * behind a beta toggle) while the idea is proven.
 *
 * HOW A PAGE'S NOTES GET BIGGER WHILE THE PAGE FRAME STAYS ONE SIZE — the load-bearing arithmetic:
 *
 *   1. Parse the score ONCE. Render it whole at the base (preset) unit-width to read OSMD's own
 *      page turns (`naturalPageBreaks`) and page-0 capacity, then resolve the user's turn edits over
 *      that base (`resolveBreaks`) — identical to how the immersive `ScoreView` derives its layout.
 *   2. `perPageSizes` turns each resolved page's measure COUNT into a unit-width: a page with fewer
 *      measures than page-0 capacity gets FEWER units (a wider staff — bigger notes), more measures
 *      gets MORE units. This is `frozenLayout.unitsToFit` applied per page instead of once per piece.
 *   3. Slice-render each page on its own: set the capture host's width to `frozenPageWidthPx(units_k)`
 *      and `drawFromMeasureNumber`/`drawUpToMeasureNumber` to that page's positional range, so OSMD
 *      lays out ONLY those measures across `units_k` units of an A4 page. Grab the page's SVG.
 *   4. Present every captured page at ONE uniform on-screen A4 box of width `PAGE_W =
 *      frozenPageWidthPx(baseUnits)`. Because `frozenPageWidthPx` is linear in units, the normalizing
 *      scale for page k is simply `baseUnits / units_k`: a sparse page (units_k < base) is scaled UP
 *      (its notes grow), a dense page (units_k > base) scaled DOWN — and BOTH land in the identical
 *      `PAGE_W × PAGE_W·√2` frame. Uniform page pitch is what lets the flick physics, the filmstrip
 *      and the page counter work exactly as they do in the single-engraving reader.
 *
 * WHAT IS DELIBERATELY NOT HERE (later phases): no marks/ink overlay, no playback cursor, no
 * tap-a-note seek. This is a reader — page display, pinch-zoom, flick page-turn, page counter, and
 * the filmstrip (via the same `.score-host svg` the shell already serializes).
 *
 * WHY THE FLICK MATH IS SHARED, NOT REWRITTEN. `pageSnap` (whole-page snap vs half-page
 * free-scroll-with-flick) and `fingerTurn` (flick-vs-drag) are pure and device-tuned; this reader
 * feeds them its own measured page tops so the two readers' thumbs feel one habit. Only the gesture
 * plumbing is re-stated here (trimmed of pen routing and seeking, which this phase has none of).
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { loadMusicXml, prepareFrozen } from "../omr/ScoreView.tsx";
import { applyPageMargins, nextFrame } from "../ui/osmdView.ts";
import { NotationSkeleton } from "../ui/Skeleton.tsx";
import { buildSnapshot } from "./layout/snapshot.ts";
import { naturalPageBreaks } from "./layout/naturalBreaks.ts";
import { readSheetFacts } from "./layout/scoreMeasures.ts";
import { resolveBreaks } from "./layout/pageBreaks.ts";
import { loadOverrides } from "./layout/breakOverrides.ts";
import { perPageSizes, type PageSize } from "./layout/perPageSizing.ts";
import {
  CANONICAL_SCALE,
  FROZEN_PAGE_ASPECT,
  FROZEN_PAGE_WIDTH_UNITS,
  MAX_ENGRAVING_UNITS,
  clampView,
  fitPageContain,
  fitPageScale,
  frozenPageWidthPx,
  frozenStaffSpacePx,
  scrollForZoom,
} from "./layout/frozenLayout.ts";
import {
  settleHalfPageScroll,
  settleSnapScroll,
  snapStops,
  turnHalfPageActive,
  turnSnapActive,
} from "./layout/pageSnap.ts";
import { releaseVelocity, sampleIsFresh } from "./fingerTurn.ts";

/** A captured page: its slice-render SVG plus the static scale that normalizes it to `PAGE_W`. */
interface RenderedPage {
  /** The engraving unit-width this page was sliced at (fewer = bigger notes). Debug/inspection. */
  units: number;
  /**
   * `baseUnits / units` — the factor that scales this page's `frozenPageWidthPx(units)`-wide SVG up
   * to the uniform `PAGE_W`. `frozenPageWidthPx` is linear in units, so this is exact: a sparse
   * page (units < base) scales UP (bigger notes), a dense page DOWN, both into one A4 box.
   */
  innerScale: number;
  /** The page's OSMD SVG markup, re-inlined so pinch-zoom stays crisp vector (not a raster <img>). */
  svgHtml: string;
}

/** What the shell drives imperatively — the subset of `ScoreViewHandle` a pure reader needs. */
export interface PerPageScoreHandle {
  /** Scroll so page `index` (0-based) tops the viewport — the filmstrip's tap-to-jump. */
  scrollToPage(index: number): void;
  /** Double-tap zoom: 2× about the given client point, or back to fit if already zoomed in. */
  toggleZoomAt(clientX: number, clientY: number): void;
}

interface PerPageScoreViewProps {
  /** Absolute URL of the MusicXML to render. */
  musicXmlUrl: string;
  /**
   * The BASE (preset) page width in engraving units — the reference size every page's own size is
   * derived RELATIVE to (`perPageSizes`), and the width of the uniform on-screen A4 box. Default L.
   */
  engravingUnits?: number;
  /**
   * Accepted for API parity with `ScoreView`'s immersive reader. Phase 1 lays the pages in a single
   * column in every orientation; the two-page landscape SPREAD is deferred with the other later-phase
   * features, so this is not yet honored (documented, not silently dropped).
   */
  spreadInLandscape?: boolean;
  /** Page count + the page under the viewport — the shell's counter + filmstrip highlight. Deduped. */
  onPageInfo?: (info: { count: number; current: number }) => void;
  /** All page SVGs have landed (or a resize re-measured) — the shell (re)builds thumbnails on this. */
  onRendered?: () => void;
}

/** Whole-page turns above this stay snap-per-flick; a page taller than the screen scrolls freely
 *  within and flicks whole pages — the same regime split `pageSnap` prices. */
const GAP_PX = 16; // canonical px between stacked pages, so page seams read as page seams
/** A one-finger touch that never travels this far is a TAP (the shell's chrome toggle), not a turn
 *  drag — matches `ScoreView.TURN_TAP_SLOP_PX` so the two readers agree on what a tap is. */
const TURN_TAP_SLOP_PX = 10;
/** How long a released turn's smooth settle owns the scroll — `ScoreView.TURN_SETTLE_MS`. */
const TURN_SETTLE_MS = 450;

/** TEMP DEBUG — mirror the shell's green overlay inputs, same channel `ScoreView` writes. */
const dbg = (patch: Record<string, unknown>): void => {
  const w = window as unknown as { __readerDbg?: Record<string, unknown> };
  w.__readerDbg = { ...(w.__readerDbg ?? {}), ...patch, t: Date.now() };
};

/**
 * The parallel per-page reader. Mounts its own OSMD instance in an offscreen capture host, slices
 * one render per page at that page's unit-width, and stacks the captured SVGs into a scroll
 * container where every page is the same uniform A4 box.
 */
export const PerPageScoreView = forwardRef<PerPageScoreHandle, PerPageScoreViewProps>(
  function PerPageScoreView(
    { musicXmlUrl, engravingUnits = FROZEN_PAGE_WIDTH_UNITS, spreadInLandscape: _spread, onPageInfo, onRendered },
    ref,
  ) {
    const baseUnits = engravingUnits;
    // The uniform on-screen page box, in canonical px (the size EVERY page presents at).
    const PAGE_W = frozenPageWidthPx(baseUnits);
    const PAGE_H = PAGE_W * FROZEN_PAGE_ASPECT;
    /** Canonical distance between one page's top and the next — the uniform page pitch. */
    const pagePitch = PAGE_H + GAP_PX;

    const wrapRef = useRef<HTMLDivElement>(null);
    /** Offscreen host OSMD engraves each slice into; its SVG is captured, never shown here. */
    const captureHostRef = useRef<HTMLDivElement>(null);

    const [pages, setPages] = useState<RenderedPage[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // Transform scale (the pinch), and the scale at which one page fits the reading viewport.
    const [view, setView] = useState(1);
    const viewRef = useRef(1);
    const fitRef = useRef(1);
    /** The user's zoom as a MULTIPLE of page-fit, so a rotation/resize keeps their chosen zoom. */
    const userFactorRef = useRef(1);
    /** Canonical page-top offsets (pre-scale), one per page — the flick snap grid. */
    const originsYRef = useRef<number[]>([]);
    /** Scroll to apply AFTER React re-sizes the scaled layer (a pinch changes scale + scroll together). */
    const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);
    const pinchActiveRef = useRef(false);

    const onPageInfoRef = useRef(onPageInfo);
    onPageInfoRef.current = onPageInfo;
    const onRenderedRef = useRef(onRendered);
    onRenderedRef.current = onRendered;
    const lastPageInfoRef = useRef<{ count: number; current: number } | null>(null);

    const applyView = useCallback((scale: number) => {
      const v = clampView(scale, fitRef.current);
      viewRef.current = v;
      setView(v);
    }, []);

    /** Recompute the reading fit for the current viewport and re-derive the view from it. */
    const refit = useCallback(() => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      const cs = window.getComputedStyle(wrap);
      const availW =
        wrap.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      const availH =
        wrap.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
      // Portrait / narrow: contain ONE whole page. Landscape: fill the width (page taller than the
      // screen → the half-page turn regime), matching the immersive `ScoreView`'s reading fits. The
      // two-page spread is deferred (Phase 1), so landscape is always the half-page fill here.
      const landscape = availW > availH;
      const readFit =
        (landscape ? fitPageScale(availW, baseUnits) : fitPageContain(availW, availH, baseUnits)) ??
        fitPageScale(availW, baseUnits);
      if (readFit == null) return;
      fitRef.current = readFit;
      applyView(readFit * userFactorRef.current);
    }, [applyView, baseUnits]);

    /** Report {count, current} when either changes — the shell's counter + filmstrip highlight. */
    const reportPageInfo = useCallback(() => {
      const cb = onPageInfoRef.current;
      const wrap = wrapRef.current;
      const origins = originsYRef.current;
      const count = origins.length;
      if (!cb || !wrap || count === 0) return;
      const scale = viewRef.current;
      if (!(scale > 0)) return;
      let current = 0;
      let best = Infinity;
      for (let i = 0; i < count; i++) {
        const d = Math.abs(origins[i] * scale - wrap.scrollTop);
        if (d < best - 1e-6) {
          best = d;
          current = i;
        }
      }
      const last = lastPageInfoRef.current;
      if (last && last.count === count && last.current === current) return;
      lastPageInfoRef.current = { count, current };
      cb({ count, current });
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        scrollToPage(index: number) {
          const wrap = wrapRef.current;
          const origins = originsYRef.current;
          if (!wrap || origins.length === 0) return;
          const i = Math.max(0, Math.min(origins.length - 1, Math.round(index)));
          wrap.scrollTo({ top: origins[i] * viewRef.current, behavior: "smooth" });
        },
        toggleZoomAt(clientX: number, clientY: number) {
          const wrap = wrapRef.current;
          const f = fitRef.current;
          if (!wrap || !(f > 0)) return;
          const r = wrap.getBoundingClientRect();
          const focal = { x: clientX - r.left, y: clientY - r.top };
          const zoomedIn = viewRef.current > f * 1.1;
          const target = zoomedIn ? f : clampView(f * 2, f);
          pendingScrollRef.current = scrollForZoom(
            { left: wrap.scrollLeft, top: wrap.scrollTop },
            focal,
            viewRef.current,
            target,
          );
          userFactorRef.current = target / f;
          applyView(target);
        },
      }),
      [applyView],
    );

    // ---- parse once, then slice-render every page at its own unit-width --------------------
    useEffect(() => {
      let cancelled = false;
      const host = captureHostRef.current;
      if (!host) return;
      setLoading(true);
      setError(null);
      setPages([]);
      originsYRef.current = [];
      lastPageInfoRef.current = null;

      const osmd = new OpenSheetMusicDisplay(host, {
        autoResize: false,
        backend: "svg",
        drawingParameters: "compact",
        drawTitle: false,
      });

      void (async () => {
        try {
          const xml = await loadMusicXml(musicXmlUrl);
          if (cancelled) return;
          prepareFrozen(osmd);
          await osmd.load(xml);
          if (cancelled) return;

          // 1. Whole-score natural render at the BASE size — reads OSMD's own page turns and the
          //    page-0 capacity the per-page fit scales from. Drawing everything is one O(score)
          //    frame (the honest cost of learning the natural layout); the per-page slices below
          //    are each only one page and cheap.
          host.style.width = `${PAGE_W}px`;
          osmd.setOptions({ drawFromMeasureNumber: 1, drawUpToMeasureNumber: Number.MAX_SAFE_INTEGER });
          applyPageMargins(osmd);
          osmd.zoom = CANONICAL_SCALE;
          osmd.render();
          if (cancelled) return;

          const facts = readSheetFacts((osmd as unknown as { Sheet?: unknown }).Sheet);
          const numbers = facts.measures.map((m) => m.number);
          if (numbers.length === 0) throw new Error("no measures to render");
          const built = buildSnapshot({
            graphic:
              (osmd as unknown as { GraphicSheet?: unknown }).GraphicSheet ??
              (osmd as unknown as { graphic?: unknown }).graphic,
            pxPerUnit: frozenStaffSpacePx(),
            pageOrigins: [], // origins are irrelevant to naturalPageBreaks (it reads page + measure)
            pageSizePx: { width: PAGE_W, height: PAGE_H },
          });
          const naturalBase = naturalPageBreaks(built.snapshot.measures);
          const first = numbers[0];
          // The user's exact page turns, resolved over OSMD's natural base — the same source and
          // precedence the immersive `ScoreView` uses (publisher ignored; natural is the base).
          const overrides = loadOverrides(musicXmlUrl);
          const breaks = resolveBreaks({
            publisher: [],
            heuristic: naturalBase,
            overrides,
            firstMeasure: first,
          });
          const baseCapacity = built.measuresOnFirstPage;
          const sizes = perPageSizes({ breaks, measures: numbers, baseUnits, baseCapacity });
          if (sizes.length === 0) throw new Error("no pages to render");
          dbg({ pp: { n: sizes.length, base: baseUnits, cap: baseCapacity, u: sizes.map((s) => Math.round(s.units)) } });

          // Printed measure number → 1-based POSITIONAL index — `drawFrom/UpToMeasureNumber` are
          // positional (they map to Min/MaxMeasureToDrawIndex), NOT printed numbers, so a pickup bar
          // or a numbering gap would slice the wrong measures without this.
          const posOf = (printed: number, fallbackFromEnd: boolean): number => {
            const exact = numbers.indexOf(printed);
            if (exact >= 0) return exact + 1;
            // No exact match (a break number that names no present measure): take the nearest real
            // measure on the correct side so the slice never runs empty.
            if (fallbackFromEnd) {
              for (let i = numbers.length - 1; i >= 0; i--) if (numbers[i] <= printed) return i + 1;
              return 1;
            }
            for (let i = 0; i < numbers.length; i++) if (numbers[i] >= printed) return i + 1;
            return numbers.length;
          };

          // OSMD normally maps `drawFrom/UpToMeasureNumber` to index = number − 1, which `posOf`'s
          // +1 cancels. BUT when the first bar is a pickup (`ImplicitMeasure`), OSMD's render drops
          // that −1 and uses the raw number — so on those scores the +1 must be removed or every
          // slice shifts a measure (wrong/duplicated bars at every seam). Pickups are ubiquitous in
          // this repertoire, so detect it once and adjust.
          const implicit = Boolean(
            (osmd as unknown as { Sheet?: { SourceMeasures?: Array<{ ImplicitMeasure?: boolean }> } })
              .Sheet?.SourceMeasures?.[0]?.ImplicitMeasure,
          );
          const adj = implicit ? 1 : 0;

          // 2. One slice-render per page, at that page's unit-width, into the uniform box.
          const captured: RenderedPage[] = [];
          for (let i = 0; i < sizes.length; i++) {
            if (cancelled) return;
            const pg: PageSize = sizes[i];
            const fromPos = posOf(pg.startMeasure, false) - adj;
            const toPos = posOf(pg.endMeasure, true) - adj;
            osmd.setOptions({ drawFromMeasureNumber: fromPos, drawUpToMeasureNumber: toPos });
            applyPageMargins(osmd); // setOptions re-runs the compact preset, which zeroes them
            osmd.zoom = CANONICAL_SCALE;
            // The units² fit is an APPROXIMATION of OSMD's real line/page breaking, so a
            // borderline-dense page can spill its last system onto a 2nd OSMD page — which would be
            // silently DROPPED (only the first svg is captured). Widen the page (smaller notes → more
            // fits) until it's a single page or we hit the legibility clamp; at MAX we accept the
            // honest clip for a genuinely over-dense page (the rare case — the point is UNDER-filled
            // pages, which never spill).
            let units = pg.units;
            for (let attempt = 0; ; attempt++) {
              host.style.width = `${frozenPageWidthPx(units)}px`;
              osmd.render();
              if (host.querySelectorAll("svg").length <= 1) break;
              if (units >= MAX_ENGRAVING_UNITS || attempt >= 4) break;
              units = Math.min(MAX_ENGRAVING_UNITS, units * 1.15);
            }
            const svg = host.querySelector("svg");
            captured.push({
              units,
              // Linear in units, so this is exact: scale a units-wide page up to the base-wide box.
              innerScale: units > 0 ? baseUnits / units : 1,
              svgHtml: svg ? svg.outerHTML : "",
            });
            // Yield between renders so N slice-renders stay chunked + cancellable rather than one
            // long blocking burst on a many-page score.
            await nextFrame();
          }
          if (cancelled) return;

          originsYRef.current = captured.map((_, i) => i * pagePitch);
          setPages(captured);
          setLoading(false);
          // Free the capture instance — the shown pages are static SVG now; nothing re-renders.
          host.innerHTML = "";
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : String(err));
            setLoading(false);
            // Collapse the shell's page counter + filmstrip (both gate on count > 1) so they don't
            // keep showing the previous reader's stale pages behind the error.
            onPageInfoRef.current?.({ count: 0, current: 0 });
          }
        }
      })();

      return () => {
        cancelled = true;
        try {
          osmd.clear();
        } catch {
          /* teardown races the render — harmless */
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- PAGE_W/PAGE_H/pagePitch derive from
      // baseUnits, which is engravingUnits; a size change REMOUNTS this reader (the shell keys on it).
    }, [musicXmlUrl, baseUnits]);

    // After the pages land: fit them, report the count + the first render, before paint.
    useLayoutEffect(() => {
      if (pages.length === 0) return;
      refit();
      reportPageInfo();
      onRenderedRef.current?.();
    }, [pages, refit, reportPageInfo]);

    // Fit before the FIRST paint so the layer never flashes at scale 1 (a 2000px page in a 390px
    // container) for a frame.
    useLayoutEffect(() => {
      refit();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only; the observer drives the rest
    }, []);

    // Re-fit on a container size change (rotation, split-screen). Pure transform — the pages are
    // already captured, so this only re-scales; a re-report keeps the page counter honest. The
    // thumbnails are NOT rebuilt (the page SVGs never change on resize), so `onRendered` stays out.
    useEffect(() => {
      const wrap = wrapRef.current;
      if (!wrap || typeof ResizeObserver === "undefined") return;
      let raf = 0;
      const ro = new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          refit();
          reportPageInfo();
        });
      });
      ro.observe(wrap);
      return () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
      };
    }, [refit, reportPageInfo]);

    // Apply a pinch's scroll compensation only AFTER React re-sized the scaled layer.
    useLayoutEffect(() => {
      const wrap = wrapRef.current;
      const pending = pendingScrollRef.current;
      if (!wrap || !pending) return;
      pendingScrollRef.current = null;
      wrap.scrollLeft = pending.left;
      wrap.scrollTop = pending.top;
    }, [view]);

    // ---- pinch-zoom + one-finger flick page-turn (the shared pure physics) -----------------
    useEffect(() => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      let startDist = 0;
      let startView = 1;
      let focal = { x: 0, y: 0 };
      let turning = false;
      let turnHalf = false;
      let turnStart = { y: 0, top: 0, moved: false };
      let turnSamples: {
        prev: { pos: number; t: number } | null;
        last: { pos: number; t: number } | null;
      } = { prev: null, last: null };
      // Where a live settle is heading, so consecutive flicks compose into consecutive turns
      // (mid-animation the offset rounds back to the start page) — `ScoreView`'s proven fix.
      let settleTarget: number | null = null;
      let settleClear = 0;
      let raf = 0;
      let latestDist = 0;

      const dist = (a: Touch, b: Touch) =>
        Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      /** Measured page-top snap stops at the CURRENT scale — recomputed per gesture so a resize
       *  reflow can never leave the turn on stale offsets. */
      const turnStops = (): number[] => snapStops(originsYRef.current, viewRef.current);

      const applyPinch = () => {
        raf = 0;
        if (!pinchActiveRef.current || startDist <= 0) return;
        const before = viewRef.current;
        const target = clampView((startView * latestDist) / startDist, fitRef.current);
        if (Math.abs(target - before) < 1e-4) return;
        pendingScrollRef.current = scrollForZoom(
          { left: wrap.scrollLeft, top: wrap.scrollTop },
          focal,
          before,
          target,
        );
        viewRef.current = target;
        setView(target);
      };

      const onTouchStart = (e: TouchEvent) => {
        if (e.touches.length === 2) {
          const d = dist(e.touches[0], e.touches[1]);
          if (d <= 0) return;
          turning = false; // a second finger promotes a nascent turn into a pinch
          startDist = d;
          startView = viewRef.current;
          latestDist = d;
          pinchActiveRef.current = true;
          const r = wrap.getBoundingClientRect();
          focal = {
            x: (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left,
            y: (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top,
          };
          wrap.style.touchAction = "none";
          return;
        }
        if (e.touches.length !== 1) return;
        const gateArgs = {
          view: viewRef.current,
          fit: fitRef.current,
          stops: turnStops(),
          viewportPx: wrap.clientHeight,
        };
        const paged = turnSnapActive(gateArgs);
        const half = turnHalfPageActive(gateArgs);
        dbg({
          ppgate: {
            v: +viewRef.current.toFixed(4),
            f: +fitRef.current.toFixed(4),
            n: gateArgs.stops.length,
            pitch: gateArgs.stops.length > 1 ? Math.round(gateArgs.stops[1] - gateArgs.stops[0]) : -1,
            vh: wrap.clientHeight,
            paged,
            half,
          },
        });
        // At the reading fit a one-finger swipe TURNS pages (hand-driven, so a native flick's
        // momentum can't fight the settle). Zoomed in, neither regime engages and the touch falls
        // through to native scroll (panning the magnified page).
        if (paged || half) {
          turnHalf = half;
          if (settleTarget != null) {
            wrap.scrollTop = settleTarget; // finish an in-flight settle before measuring
            settleTarget = null;
          }
          turning = true;
          turnStart = { y: e.touches[0].clientY, top: wrap.scrollTop, moved: false };
          turnSamples = { prev: null, last: { pos: wrap.scrollTop, t: performance.now() } };
          wrap.style.touchAction = "none";
        }
      };

      const onTouchMove = (e: TouchEvent) => {
        if (turning) {
          if (e.touches.length !== 1) return;
          e.preventDefault(); // keep native scroll (and its momentum) out of the gesture
          const dy = e.touches[0].clientY - turnStart.y;
          if (Math.abs(dy) > TURN_TAP_SLOP_PX) turnStart.moved = true;
          const next = turnStart.top - dy;
          wrap.scrollTop = next;
          turnSamples.prev = turnSamples.last;
          turnSamples.last = { pos: next, t: performance.now() };
          return;
        }
        if (!pinchActiveRef.current || e.touches.length !== 2) return;
        e.preventDefault();
        latestDist = dist(e.touches[0], e.touches[1]);
        if (!raf) raf = requestAnimationFrame(applyPinch);
      };

      const onTouchEnd = (e: TouchEvent) => {
        if (turning) {
          if (e.touches.length >= 1) return; // a finger remains — keep driving the turn
          turning = false;
          wrap.style.touchAction = "";
          const samples = turnSamples;
          turnSamples = { prev: null, last: null };
          const cancelledTouch = e.type === "touchcancel";
          // A TAP (never moved past slop) is the shell's chrome toggle — no settle, so the click
          // that follows arrives with the sheet exactly where it was.
          if (!turnStart.moved && !cancelledTouch) return;
          const velocity =
            !cancelledTouch && sampleIsFresh(samples.last, performance.now())
              ? releaseVelocity(samples.prev, samples.last)
              : 0;
          const settle = turnHalf ? settleHalfPageScroll : settleSnapScroll;
          const target = settle({
            stops: turnStops(),
            startScroll: turnStart.top,
            pos: wrap.scrollTop,
            velocity,
            maxScroll: wrap.scrollHeight - wrap.clientHeight,
          });
          if (target === wrap.scrollTop) {
            settleTarget = null;
            return;
          }
          settleTarget = target;
          window.clearTimeout(settleClear);
          settleClear = window.setTimeout(() => {
            settleTarget = null;
          }, TURN_SETTLE_MS);
          wrap.scrollTo({ top: target, behavior: "smooth" });
          return;
        }
        if (!pinchActiveRef.current) return;
        if (e.touches.length >= 2) return; // one lifted but two remain — keep pinching
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        pinchActiveRef.current = false;
        wrap.style.touchAction = "";
        if (fitRef.current > 0) userFactorRef.current = viewRef.current / fitRef.current;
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
        if (raf) cancelAnimationFrame(raf);
        window.clearTimeout(settleClear);
        pinchActiveRef.current = false;
        wrap.style.touchAction = "";
      };
    }, []);

    const naturalW = PAGE_W;
    const naturalH = pages.length > 0 ? pages.length * PAGE_H + (pages.length - 1) * GAP_PX : 0;

    return (
      <div
        className="score-viewer"
        style={{ position: "relative", margin: 0, flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }}
      >
        <div
          className="score-wrap"
          ref={wrapRef}
          onScroll={reportPageInfo}
          style={{ flex: "1 1 auto", minHeight: 0, maxHeight: "none", marginTop: 0, borderRadius: 0 }}
        >
          {loading && <NotationSkeleton />}
          {error && <p className="status-bad mono">Could not render score: {error}</p>}

          {/* Sizer carries the scaled stack's footprint so the container scrolls the right distance;
              centered when narrower than the viewport (auto margins collapse once wider). */}
          <div style={{ position: "relative", width: naturalW * view, height: naturalH * view, margin: "0 auto" }}>
            {/* The scaled layer — one transform over every page, so pinch costs nothing per page. */}
            <div style={{ position: "absolute", left: 0, top: 0, width: naturalW, height: naturalH, transform: `scale(${view})`, transformOrigin: "0 0" }}>
              {pages.map((pg, i) => (
                // Class `score-host` so the shell's filmstrip finds these SVGs exactly as it finds
                // the single-engraving reader's (`.score-host svg`). One uniform A4 box per page.
                <div
                  key={i}
                  className="score-host"
                  style={{ position: "absolute", left: 0, top: i * pagePitch, width: PAGE_W, height: PAGE_H, overflow: "hidden", background: "#fff" }}
                >
                  {/* Normalize this page's own-size SVG up/down to the uniform box (baseUnits/units). */}
                  <div
                    style={{ position: "absolute", left: 0, top: 0, width: frozenPageWidthPx(pg.units), transform: `scale(${pg.innerScale})`, transformOrigin: "0 0" }}
                    dangerouslySetInnerHTML={{ __html: pg.svgHtml }}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Offscreen capture host — OSMD engraves each slice here; its SVG is copied out, never shown.
            width:0 + overflow:hidden clips it while the inner .osmd page keeps its explicit width. */}
        <div
          aria-hidden
          style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, overflow: "hidden", opacity: 0, pointerEvents: "none" }}
        >
          <div ref={captureHostRef} />
        </div>

        {loading && !error && (
          <div style={coverStyle}>
            <span className="spinner" />
            <div style={{ fontWeight: 700 }}>Rendering pages…</div>
          </div>
        )}
      </div>
    );
  },
);

const coverStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 6,
  background: "#fff",
  color: "#111",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 12,
  padding: 24,
};
