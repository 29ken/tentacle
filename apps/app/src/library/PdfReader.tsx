import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { bytesFromBase64, useImports } from "../state/useImports.ts";
import { loadPdf, type PdfDoc } from "./pdfjs.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";

/**
 * Full-screen reader for an imported PDF scan (IMSLP or a picked file). Read-only —
 * a scan carries no note data, so there's no cursor, playback or grading here; it's
 * the picture-book cousin of FullscreenScore, sharing its shell (portal overlay,
 * scroll-snap pages, tap-to-toggle chrome, size presets, page counter, Escape +
 * body-scroll-lock) but rendering pdf.js canvases instead of notation.
 *
 * Pages render LAZILY as they scroll near the viewport (IntersectionObserver), and
 * far-away canvases are released — a 40-page scan at 2× DPR would otherwise pin
 * hundreds of MB and crash the tab on a phone. Wrappers are created up front at each
 * page's true aspect so the scrollbar length and page counter are correct before any
 * page has drawn.
 */
const SIZES = [
  { label: "A", mul: 1.0 }, // fit-width
  { label: "AA", mul: 1.5 },
  { label: "AAA", mul: 2.2 },
];
/** Cap the backing-store resolution: past 2× the extra pixels cost memory for no
 *  visible gain on a scan. */
const DPR_CAP = 2;
/**
 * Hard ceiling on a canvas's backing store, in pixels.
 *
 * iOS/WKWebView refuses to allocate a canvas past roughly 16.7M px — and it does so
 * SILENTLY: getContext() still hands back a context, drawing reports no error, and the
 * page comes out BLANK. At the "AAA" preset on a 2× screen an A4 page works out to
 * ~4500×6400 ≈ 29M px, which is exactly how a saved scan renders as empty white pages.
 * Staying under the limit costs a little sharpness at the largest preset and is the
 * difference between a soft page and no page at all.
 */
const MAX_CANVAS_PX = 12_000_000;
/** Keep a canvas for pages within this many of the one on screen; release the rest. */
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
  const ioRef = useRef<IntersectionObserver | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  // Mirror of `page` for the IntersectionObserver callback. The callback closes over
  // the render in which the effect ran, so reading the `page` STATE there pinned it at
  // 1 forever — releaseFarPages then treated every page past 3 as "far" and wiped its
  // canvas moments after drawing it, blanking pages as you scrolled.
  const pageRef = useRef(1);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [chrome, setChrome] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sizeIdx, setSizeIdx] = useState(() => useSheetPrefs.getState().sizeIdx);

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
      ioRef.current?.disconnect();
      // Stop every in-flight render before tearing the document down — a render that
      // outlives its document throws on objects that no longer exist.
      tasksRef.current.forEach((t) => t.cancel());
      tasksRef.current.clear();
      void docRef.current?.loadingTask.destroy();
      docRef.current = null;
      renderedRef.current.clear();
    };
  }, [importId]);

  // --- build page wrappers + wire lazy rendering (re-runs on size change) --------
  useEffect(() => {
    const host = hostRef.current;
    const doc = docRef.current;
    if (!host || !doc || numPages === 0) return;
    let cancelled = false;
    ioRef.current?.disconnect();
    // A size change rebuilds every wrapper, so anything still drawing is rendering into
    // a canvas that is about to be thrown away — and would collide with the re-render.
    tasksRef.current.forEach((t) => t.cancel());
    tasksRef.current.clear();
    renderedRef.current.clear();
    host.replaceChildren();
    wrappersRef.current = [];

    const cssW = (host.clientWidth || window.innerWidth) * SIZES[sizeIdx].mul;
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);

    void (async () => {
      // Size every page's wrapper to its true aspect up front, so the scroll length
      // is right immediately (before any page has rendered).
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
        const w = document.createElement("div");
        w.dataset.page = String(n);
        Object.assign(w.style, {
          width: `${cssW}px`,
          height: `${cssW * aspect}px`,
          margin: "0 auto 10px",
          background: "#fff",
          scrollSnapAlign: "start",
          scrollSnapStop: "always",
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        } as CSSProperties);
        host.appendChild(w);
        wrappersRef.current.push(w);
      }
      if (cancelled) return;

      const io = new IntersectionObserver(
        (entries) => {
          // rootMargin below reports a whole screenful of pages at once, so "the page
          // you're on" is the LOWEST-numbered visible one — not the last entry in the
          // batch. Taking the last made the current page jump ahead on open, which then
          // made releaseFarPages judge the page actually on screen "far" and wipe it.
          let top = Infinity;
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) {
              void renderPage(n, e.target as HTMLDivElement, cssW, dpr);
              if (n < top) top = n;
            }
          }
          if (top !== Infinity) {
            pageRef.current = top;
            setPage((p) => (p === top ? p : top));
          }
          releaseFarPages();
        },
        // Render a screen ahead/behind so a page is drawn before it's scrolled to.
        { root: host, rootMargin: "120% 0px" },
      );
      wrappersRef.current.forEach((w) => io.observe(w));
      ioRef.current = io;
    })();

    return () => {
      cancelled = true;
      ioRef.current?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numPages, sizeIdx]);

  const renderPage = async (n: number, wrapper: HTMLDivElement, cssW: number, dpr: number) => {
    const doc = docRef.current;
    // tasksRef guards the window between "render started" and "render finished":
    // renderedRef alone was not enough, because releaseFarPages could drop the page
    // from it mid-flight and let a second, concurrent render start on the same page.
    if (!doc || renderedRef.current.has(n) || tasksRef.current.has(n)) return;
    renderedRef.current.add(n);
    try {
      const pg = await doc.getPage(n);
      const base = pg.getViewport({ scale: 1 });
      // Fit the page to the chosen width, then back off if that would exceed the
      // platform's canvas budget (see MAX_CANVAS_PX) — a softer page beats a blank one.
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
      wrapper.replaceChildren(canvas);
      const task = pg.render({ canvas, canvasContext: ctx, viewport: vp });
      tasksRef.current.set(n, task);
      await task.promise;
    } catch (e) {
      renderedRef.current.delete(n); // let it retry when it scrolls back into view
      // Cancelling a render (releaseFarPages) rejects with RenderingCancelledException —
      // that's routine bookkeeping, not a failure worth showing anyone.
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
  };

  /** Drop canvases for pages far from the current one, so memory stays bounded. */
  const releaseFarPages = () => {
    for (const n of [...renderedRef.current]) {
      if (Math.abs(n - pageRef.current) > KEEP_WINDOW) {
        // Stop an in-flight render BEFORE removing its canvas, so it can't come back
        // and re-render this page alongside a later one (see tasksRef).
        tasksRef.current.get(n)?.cancel();
        tasksRef.current.delete(n);
        wrappersRef.current[n - 1]?.replaceChildren();
        renderedRef.current.delete(n);
      }
    }
  };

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
      <div ref={hostRef} style={pagesStyle} />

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

      <button
        aria-label="Notation size"
        title="Size"
        style={hide(scaleBtnStyle)}
        onClick={(e) => {
          e.stopPropagation();
          const next = (sizeIdx + 1) % SIZES.length;
          setSizeIdx(next);
          useSheetPrefs.getState().setSizeIdx(next);
        }}
      >
        {SIZES[sizeIdx].label}
      </button>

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

const pagesStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  overflowX: "hidden",
  overflowY: "auto",
  scrollSnapType: "y proximity",
  WebkitOverflowScrolling: "touch",
  userSelect: "none",
  WebkitUserSelect: "none",
};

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
const scaleBtnStyle: CSSProperties = {
  ...roundBtn,
  top: "calc(env(safe-area-inset-top, 0px) + 10px)",
  left: "calc(env(safe-area-inset-left, 0px) + 10px)",
  fontWeight: 700,
  letterSpacing: 1,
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
