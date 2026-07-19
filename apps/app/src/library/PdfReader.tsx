import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { bytesFromBase64, useImports } from "../state/useImports.ts";
import { loadPdf, type PdfDoc } from "./pdfjs.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";

/**
 * Full-screen reader for an imported PDF scan (IMSLP or a picked file). Read-only —
 * a scan carries no note data, so there's no cursor, playback or grading here; it's
 * the picture-book cousin of FullscreenScore, sharing its shell (portal overlay,
 * scroll-snap pages, tap-to-toggle chrome, page counter, Escape + body-scroll-lock)
 * but rendering pdf.js canvases instead of notation.
 *
 * Pages near the one on screen are rendered and the rest reduced to placeholders by
 * an idempotent reconcile pass (see reconcile), and far-away canvases are released — a 40-page scan at 2× DPR would otherwise pin
 * hundreds of MB and crash the tab on a phone. Wrappers are created up front at each
 * page's true aspect so the scrollbar length and page counter are correct before any
 * page has drawn.
 */
/**
 * Pages are laid out to READ, not to zoom: one page filling the screen upright, and a
 * two-page spread turned sideways — the way music actually sits on a stand. Each screen
 * is a scroll-snap target, so a swipe turns the page (or the spread) rather than
 * scrolling into an arbitrary position. That replaces the old A/AA/AAA size presets,
 * which only ever produced a page too big or too small for the screen you were on.
 */
const pagesPerScreen = (landscape: boolean): number => (landscape ? 2 : 1);
/** Breathing room between the two pages of a spread, and around a single page. */
const PAGE_GAP = 8;
/** Cap the backing-store resolution: past 2× the extra pixels cost memory for no
 *  visible gain on a scan. */
const DPR_CAP = 2;
/**
 * Hard ceiling on a canvas's backing store, in pixels.
 *
 * iOS/WKWebView refuses to allocate a canvas past roughly 16.7M px — and it does so
 * SILENTLY: getContext() still hands back a context, drawing reports no error, and the
 * page comes out BLANK. Pages are fitted to the screen now so this is headroom rather
 * than a limit we expect to reach, but a very large page on a 3× screen could still
 * cross it — and a slightly soft page beats no page at all.
 */
const MAX_CANVAS_PX = 12_000_000;
/**
 * Run work once the main thread is free, so it can never stall a swipe.
 * requestIdleCallback only reached Safari recently, hence the timeout fallback.
 */
const idle = (fn: () => void): void => {
  const ric = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  if (typeof ric === "function") ric(fn, { timeout: 2000 });
  else window.setTimeout(fn, 200);
};
/**
 * Keep a full-resolution canvas for pages within this many of the one on screen.
 * Wide enough that flicking between neighbouring pages never drops one to the low-res
 * placeholder — that read as "the page went blurry".
 */
const KEEP_WINDOW = 2;

export function PdfReader({
  importId,
  title,
  onClose,
}: {
  importId: string;
  title: string;
  onClose: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<PdfDoc | null>(null);
  const wrappersRef = useRef<HTMLDivElement[]>([]);
  const renderedRef = useRef<Set<number>>(new Set()); // 1-based pages with a live canvas
  // In-flight pdf.js render tasks, by page. pdf.js hands out ONE PDFPageProxy per page,
  // and rendering it twice concurrently makes the second render lose its image objects:
  // it warns "Dependent image isn't ready yet" and paints the page background WHITE with
  // no scan on it — no exception, so it looks exactly like an empty sheet. Keeping the
  // task lets us refuse a second render and cancel one before dropping its canvas.
  const tasksRef = useRef<Map<number, { cancel: () => void }>>(new Map());
  // Per-page work queue. Cancelling a render and calling pdf.js's cleanup() are both
  // asynchronous, so flicking back and forth could land a cleanup INSIDE the next
  // render and wipe a page that had just drawn — leaving it white for good. Chaining
  // each page's work means the previous render fully unwinds before the next starts.
  const chainRef = useRef<Map<number, Promise<void>>>(new Map());
  /**
   * Raster cache: a page's finished pixels, as a compressed JPEG, keyed by page.
   *
   * A live canvas is ~20MB, so only a few can stay resident — but re-rendering from the
   * PDF costs a full JPEG2000 decode (pdf.js does it in WASM, and pg.cleanup() forces it
   * to start over), which is the ~second-long gap that showed as a blank or soft page.
   * A JPEG of the same pixels is ~300KB, so EVERY page a reader has opened can be kept
   * for the whole session and restored in a frame or two, without ever touching the PDF
   * again. This is what a normal PDF viewer does: decode once, then page from cache.
   *
   * Invalidated whenever the layout changes, since the pixels are resolution-specific.
   */
  const rasterRef = useRef<Map<number, Blob>>(new Map());
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  // Last known page. Only a fallback for before the layout has been measured —
  // everything that matters reads currentPage(), which is derived from live scroll.
  const pageRef = useRef(1);
  // Geometry of the current layout, so the scroll handler can turn a scroll offset into
  // a page number without re-deriving the layout.
  const perScreenRef = useRef(1);
  const screenSizeRef = useRef(1);
  const axisHorizontalRef = useRef(false);
  // True while a swipe is actually moving. Heavy work (a fresh pdf.js render, JPEG
  // encoding) is held back until it settles, so nothing can stall the gesture.
  const scrollingRef = useRef(false);
  const dprRef = useRef(1);
  const slotWRef = useRef(0);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [chrome, setChrome] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Re-laid out whenever the window changes: rotating the iPad switches between a single
  // page and a two-page spread, so the page geometry is derived from the viewport rather
  // than from a stored zoom level.
  // The page-turn axis the player chose (onboarding / settings). The store has held
  // this since onboarding but no reader honoured it; ←→ turns pages sideways, ↕ turns
  // them up-down. It drives the scroll axis AND the snap axis so a swipe turns exactly
  // one screenful either way.
  const direction = useSheetPrefs((s) => s.direction);
  const horizontal = direction === "horizontal";
  const [viewport, setViewport] = useState(() => ({
    w: typeof window === "undefined" ? 0 : window.innerWidth,
    h: typeof window === "undefined" ? 0 : window.innerHeight,
  }));

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);

  // --- load the document from the local pin -------------------------------------
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRenderError(null);
    void (async () => {
      const b64 = await useImports.getState().readBase64(importId);
      if (cancelled) return;
      if (!b64) {
        setError("This score isn't saved on this device.");
        setLoading(false);
        return;
      }
      try {
        const doc = await loadPdf(bytesFromBase64(b64));
        if (cancelled) {
          void doc.loadingTask.destroy();
          return;
        }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Couldn't open this PDF.");
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      // Stop every in-flight render before tearing the document down — a render that
      // outlives its document throws on objects that no longer exist.
      tasksRef.current.forEach((t) => t.cancel());
      tasksRef.current.clear();
      void docRef.current?.loadingTask.destroy();
      docRef.current = null;
      renderedRef.current.clear();
      rasterRef.current.clear();
    };
  }, [importId]);

  // --- build page wrappers + wire lazy rendering (re-runs on size change) --------
  useEffect(() => {
    const host = hostRef.current;
    const doc = docRef.current;
    if (!host || !doc || numPages === 0) return;
    let cancelled = false;
    // A size change rebuilds every wrapper, so anything still drawing is rendering into
    // a canvas that is about to be thrown away — and would collide with the re-render.
    tasksRef.current.forEach((t) => t.cancel());
    tasksRef.current.clear();
    renderedRef.current.clear();
    // Cached pixels are tied to the resolution they were drawn at, so a re-layout
    // (rotation, size change) retires them.
    rasterRef.current.clear();
    host.replaceChildren();
    wrappersRef.current = [];

    const hostW = host.clientWidth || viewport.w;
    const hostH = host.clientHeight || viewport.h;
    const perScreen = pagesPerScreen(hostW > hostH);
    // Space one page may occupy once the gaps are removed. A page is fitted INSIDE this
    // slot preserving its aspect, so nothing is ever cropped or stretched.
    const slotW = (hostW - PAGE_GAP * (perScreen + 1)) / perScreen;
    const slotH = hostH - PAGE_GAP * 2;
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    perScreenRef.current = perScreen;
    screenSizeRef.current = horizontal ? hostW : hostH;
    axisHorizontalRef.current = horizontal;
    dprRef.current = dpr;
    slotWRef.current = slotW;

    void (async () => {
      let screen: HTMLDivElement | null = null;
      for (let n = 1; n <= doc.numPages; n++) {
        if (cancelled) return;
        let aspect = Math.SQRT2; // A4 fallback if a page's size can't be read
        try {
          const base = (await doc.getPage(n)).getViewport({ scale: 1 });
          aspect = base.height / base.width;
        } catch {
          /* keep the fallback */
        }
        if (cancelled) return;

        // Start a new screenful every `perScreen` pages. The SCREEN is the snap target,
        // not the page, so sideways a swipe turns the whole spread at once.
        if ((n - 1) % perScreen === 0) {
          screen = document.createElement("div");
          Object.assign(screen.style, {
            // One full screenful, sized on the scroll axis so exactly one lands per
            // swipe; `flex: 0 0 auto` stops the flex row from squeezing them together.
            width: `${hostW}px`,
            height: `${hostH}px`,
            flex: "0 0 auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: `${PAGE_GAP}px`,
            scrollSnapAlign: "start",
            // NO scrollSnapStop: "always" here. That forbids momentum from passing a
            // snap point, so a flick could never travel more than one page — it read as
            // the swipe freezing and needing a second flick. Snapping still lands the
            // scroll on a page; it just no longer blocks the gesture.
          } as CSSProperties);
          host.appendChild(screen);
        }

        const pw = Math.min(slotW, slotH / aspect);
        const w = document.createElement("div");
        w.dataset.page = String(n);
        // renderPage reads its target width from here: pages may differ in aspect, so
        // there is no longer one width that describes the whole document.
        w.dataset.cssw = String(pw);
        Object.assign(w.style, {
          width: `${pw}px`,
          height: `${pw * aspect}px`,
          flex: "0 0 auto",
          background: "#fff",
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        } as CSSProperties);
        screen?.appendChild(w);
        wrappersRef.current.push(w);
      }
      if (cancelled) return;

      // Draw what belongs on screen now; every scroll re-runs the same pass.
      reconcile();
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numPages, viewport.w, viewport.h, horizontal]);

  /**
   * The page currently on screen, computed from the live scroll offset.
   *
   * Everything that decides what to keep must read this rather than the `page` state or
   * pageRef: the observer and the scroll listener fire in either order, so a stale value
   * made releaseFarPages judge the page you had just arrived at "far" and drop it.
   */
  const currentPage = (): number => {
    const host = hostRef.current;
    if (!host) return pageRef.current;
    const step = screenSizeRef.current || 1;
    const pos = axisHorizontalRef.current ? host.scrollLeft : host.scrollTop;
    return Math.max(1, Math.round(pos / step) * perScreenRef.current + 1);
  };

  /** Whether a page is close enough to the one on screen to deserve a full canvas. */
  const isNear = (n: number, cur: number): boolean => Math.abs(n - cur) <= KEEP_WINDOW;

  /** Run a page's work after whatever was already queued for that page. */
  const queue = (n: number, job: () => Promise<void>): void => {
    const prev = chainRef.current.get(n) ?? Promise.resolve();
    chainRef.current.set(
      n,
      prev.then(job, job).catch(() => {}),
    );
  };

  const renderPage = (n: number): void => {
    const wrapper = wrappersRef.current[n - 1];
    if (!wrapper || !docRef.current || renderedRef.current.has(n)) return;
    const cssW = Number(wrapper.dataset.cssw) || slotWRef.current;
    const dpr = dprRef.current;
    renderedRef.current.add(n);
    queue(n, async () => {
      const doc = docRef.current;
      // Bail ONLY if the document went away or this wrapper belongs to a superseded
      // layout. Never bail on "it looks far now": reconcile owns that decision, and a
      // request dropped here would have nothing left to re-issue it.
      if (!doc || wrappersRef.current[n - 1] !== wrapper) return;
      try {
        // FAST PATH: this page has been drawn before, so restore its pixels instead of
        // decoding the PDF again. Identical resolution, a fraction of the time.
        const cachedRaster = rasterRef.current.get(n);
        if (cachedRaster) {
          const bmp = await createImageBitmap(cachedRaster);
          if (wrappersRef.current[n - 1] !== wrapper) {
            bmp.close();
            return;
          }
          const cv = document.createElement("canvas");
          cv.width = bmp.width;
          cv.height = bmp.height;
          Object.assign(cv.style, { width: "100%", height: "100%", display: "block" });
          const cctx = cv.getContext("2d");
          if (cctx) {
            cctx.drawImage(bmp, 0, 0);
            bmp.close();
            wrapper.replaceChildren(cv);
            return;
          }
          bmp.close(); // no context — fall through and re-render from the PDF
        }
        const pg = await doc.getPage(n);
        // pdf.js's decoded image objects do not survive a previous render, so a FIRST
        // render must start from a clean page state or it draws a blank white page.
        // Sequenced inside the queue, so this can never land on top of a live render.
        pg.cleanup();
        const base = pg.getViewport({ scale: 1 });
        // Fit the page to its slot, then back off if that would exceed the platform's
        // canvas budget (see MAX_CANVAS_PX) — a softer page beats a blank one.
        let scale = (cssW / base.width) * dpr;
        const px = base.width * scale * (base.height * scale);
        if (px > MAX_CANVAS_PX) scale *= Math.sqrt(MAX_CANVAS_PX / px);
        const vp = pg.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        Object.assign(canvas.style, { width: "100%", height: "100%", display: "block" });
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no 2d context");
        const task = pg.render({ canvas, canvasContext: ctx, viewport: vp });
        tasksRef.current.set(n, task);
        await task.promise;
        // Swap in ONLY once it is fully drawn. Attaching the canvas up front meant the
        // page showed an empty white rectangle for as long as the scan took to decode.
        wrapper.replaceChildren(canvas);
        // Keep the pixels so this page never has to be decoded again this session.
        // Encoding a ~5MP canvas to JPEG costs real main-thread time, so wait for a
        // quiet moment: the page is already on screen, and the cache only pays off the
        // NEXT time this page is visited.
        idle(() => {
          canvas.toBlob(
            (blob) => {
              if (blob) rasterRef.current.set(n, blob);
            },
            "image/jpeg",
            0.92,
          );
        });
      } catch (e) {
        renderedRef.current.delete(n); // let it retry when it scrolls back into view
        // Cancelling a render (releaseFarPages) rejects with RenderingCancelledException —
        // routine bookkeeping, not a failure worth showing anyone.
        const cancelled = e instanceof Error && e.name === "RenderingCancelledException";
        if (!cancelled) {
          // Don't fail silently: a swallowed error here is indistinguishable from a blank
          // page, which is precisely what made the empty-scan bug so hard to place.
          console.warn(`[PdfReader] page ${n} failed to render`, e);
          setRenderError((prev) => prev ?? (e instanceof Error ? e.message : "render failed"));
        }
      } finally {
        tasksRef.current.delete(n);
      }
    });
  };

  /**
   * Swap a page's full-resolution canvas for a small copy of what it was showing.
   *
   * A fitted page is ~20MB of backing store, so they cannot all stay resident — but a
   * page must NEVER go blank. At a third scale it costs a tenth of the memory and
   * holds the page's place until the cached pixels are restored — which now takes a
 * frame or two rather than a full JPEG2000 decode (see rasterRef), so this is a guard
 * against a blank flash rather than something a reader should ever get a look at. If the copy fails
   * for any reason we keep the full canvas: spending memory beats showing nothing.
   */
  const shrinkToPlaceholder = (wrapper: HTMLDivElement | undefined): void => {
    const full = wrapper?.querySelector("canvas");
    if (!wrapper || !full) return;
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(full.width * 0.3));
    small.height = Math.max(1, Math.round(full.height * 0.3));
    Object.assign(small.style, { width: "100%", height: "100%", display: "block" });
    try {
      const sctx = small.getContext("2d");
      if (!sctx) return;
      sctx.drawImage(full, 0, 0, small.width, small.height);
      wrapper.replaceChildren(small);
    } catch {
      /* keep the full canvas rather than risk emptying the page */
    }
  };

  /** Drop canvases for pages far from the current one, so memory stays bounded. */
  /** Give up a page's full canvas, leaving its placeholder in place. */
  const release = (n: number): void => {
    // Stop an in-flight render BEFORE removing its canvas, so it can't come back and
    // re-render this page alongside a later one (see tasksRef). cleanup() is NOT called
    // here: it is asynchronous, so it could land inside a later render and blank it.
    // renderPage does it, in order, immediately before drawing.
    tasksRef.current.get(n)?.cancel();
    tasksRef.current.delete(n);
    renderedRef.current.delete(n);
    shrinkToPlaceholder(wrappersRef.current[n - 1]);
  };

  /**
   * Make the rendered set match where the reader is, in one idempotent pass.
   *
   * This replaces an IntersectionObserver, and the difference is the whole point. An
   * observer is EDGE-triggered: it reports a page only when its visibility CHANGES. So
   * a render request dropped for any reason was never re-issued — and because the
   * read-ahead margin left nearby pages permanently "intersecting", no further event
   * ever came for them. Those pages stayed blank, or stuck at their placeholder, for
   * good. Declaring "these pages should be sharp" instead can be run as often as we
   * like and converges from any state, however it was reached.
   */
  const reconcile = (): void => {
    const total = wrappersRef.current.length;
    if (!total) return;
    // Do NOTHING to the DOM while a swipe is moving. Swapping a page's canvas inside a
    // scroll-snap container makes Safari re-evaluate snapping mid-gesture, which drags
    // the scroller back to the current snap point — scrolling forward agreed with the
    // pull, scrolling back fought it and felt locked. The settle pass (90ms after the
    // last scroll event) does all the work instead, and reconcile is idempotent so
    // nothing is lost by sitting this one out.
    if (scrollingRef.current) return;
    const cur = currentPage();
    const want: number[] = [];
    for (let n = 1; n <= total; n++) {
      if (isNear(n, cur)) want.push(n);
      else if (renderedRef.current.has(n)) release(n);
    }
    // Nearest first: the page being read draws before the ones read ahead.
    want.sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur));
    for (const n of want) renderPage(n);
  };

  /**
   * The page number, taken from how far the reader has scrolled.
   *
   * Each screenful is exactly one scroll "step", so the current screen is the offset
   * divided by that step — rounded, so the number flips when a page is more than half
   * way across rather than the instant its edge appears. Sideways that is the first
   * page of the spread, which is what a reader means by "the page I'm on".
   */
  useEffect(() => {
    const host = hostRef.current;
    if (!host || numPages === 0) return;
    let frame = 0;
    let settle = 0;
    const apply = () => {
      frame = 0;
      const n = Math.min(numPages, currentPage());
      pageRef.current = n;
      setPage((prev) => (prev === n ? prev : n));
      // Re-derive what should be sharp on EVERY scroll. It is cheap when nothing
      // changed (renderPage returns at once for pages already rendered), and it is what
      // guarantees a page can never be left blank or stuck blurry: whatever state the
      // reader ends up in, the next scroll puts it right.
      reconcile();
    };
    // Coalesce a burst of scroll events into one pass per frame, and mark the gesture
    // as in-flight so no heavy work starts underneath it. Once the scroll has been quiet
    // briefly, run one more pass — that is the one allowed to render fresh pages.
    const done = () => {
      if (settle) {
        clearTimeout(settle);
        settle = 0;
      }
      scrollingRef.current = false;
      reconcile();
    };
    // `scrollend` fires once scrolling AND the snap animation have finished, which is
    // the only moment it is safe to touch the DOM: mutating while the scroller is still
    // settling makes Safari re-snap, which quietly undid a gentle swipe and made it look
    // like the first swipe back never registered. Timer fallback where it is missing —
    // it must be long enough to outlast a snap animation, not just the finger.
    const hasScrollEnd = "onscrollend" in window;
    const onScroll = () => {
      scrollingRef.current = true;
      if (!frame) frame = requestAnimationFrame(apply);
      if (hasScrollEnd) return;
      if (settle) clearTimeout(settle);
      settle = window.setTimeout(done, 260);
    };
    apply();
    host.addEventListener("scroll", onScroll, { passive: true });
    if (hasScrollEnd) host.addEventListener("scrollend", done);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (settle) clearTimeout(settle);
      scrollingRef.current = false;
      host.removeEventListener("scroll", onScroll);
      if (hasScrollEnd) host.removeEventListener("scrollend", done);
    };
  }, [numPages, horizontal, viewport.w, viewport.h]);

  // Esc to close; lock the background scroll while the overlay is up.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const hide = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  return createPortal(
    <div style={overlayStyle} onClick={() => setChrome((c) => !c)}>
      <div ref={hostRef} style={pagesStyle(horizontal)} />

      {loading && !error && (
        <div style={centerStyle}>
          <span className="spinner" /> Opening {title}…
        </div>
      )}
      {error && (
        <p style={centerStyle} className="status-bad mono">
          {error}
        </p>
      )}
      {/* A page that fails to draw would otherwise just look like an empty sheet. */}
      {!error && renderError && (
        <p style={hide(renderErrorStyle)} className="mono">
          Couldn’t draw a page: {renderError}
        </p>
      )}

      {numPages > 1 && (
        <span style={hide(pageCountStyle)}>
          {page} / {numPages}
        </span>
      )}

      <button
        aria-label="Close"
        style={hide(closeStyle)}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        ✕
      </button>
    </div>,
    document.body,
  );
}

const overlayStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  background: "#525659", // a reader grey, so page edges read against it
  overflow: "hidden",
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 12px)",
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
};

/** The scroll container, laid out along whichever axis the player turns pages on. */
const pagesStyle = (horizontal: boolean): CSSProperties => ({
  width: "100%",
  height: "100%",
  display: horizontal ? "flex" : "block",
  overflowX: horizontal ? "auto" : "hidden",
  overflowY: horizontal ? "hidden" : "auto",
  scrollSnapType: horizontal ? "x mandatory" : "y mandatory",
  WebkitOverflowScrolling: "touch",
  userSelect: "none",
  WebkitUserSelect: "none",
});

const centerStyle: CSSProperties = {
  position: "absolute",
  top: "50%",
  left: "50%",
  transform: "translate(-50%, -50%)",
  color: "#fff",
  zIndex: 1001,
};

const roundBtn: CSSProperties = {
  position: "absolute",
  zIndex: 1002,
  minWidth: 44,
  height: 44,
  padding: "0 12px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "rgba(0,0,0,.6)",
  color: "#fff",
  fontSize: 16,
  lineHeight: 1,
  cursor: "pointer",
  transition: "opacity .2s",
};
const closeStyle: CSSProperties = {
  ...roundBtn,
  top: "calc(env(safe-area-inset-top, 0px) + 10px)",
  right: "calc(env(safe-area-inset-right, 0px) + 10px)",
  fontSize: 20,
};
const renderErrorStyle: CSSProperties = {
  position: "absolute",
  bottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1001,
  maxWidth: "88%",
  fontSize: 12,
  color: "#fff",
  background: "rgba(140,0,0,.75)",
  padding: "6px 12px",
  borderRadius: 8,
  textAlign: "center",
  transition: "opacity .2s",
};
const pageCountStyle: CSSProperties = {
  position: "absolute",
  top: "calc(env(safe-area-inset-top, 0px) + 18px)",
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1001,
  fontSize: 13,
  color: "#fff",
  background: "rgba(0,0,0,.5)",
  padding: "4px 12px",
  borderRadius: 999,
  pointerEvents: "none",
};
