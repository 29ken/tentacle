import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { renderProgressively } from "../ui/osmdView.ts";

/**
 * Full-screen, swipe-paged sheet-music reader for a library piece.
 *
 * Renders the MusicXML in OSMD's *paged* mode and lays the pages out in a
 * horizontal CSS scroll-snap strip, so a swipe flips one page at a time with no
 * gesture code of our own. A single tap toggles the chrome: an ✕ (top-right) to
 * exit, a scale button (top-left) to resize the notation, and the action bar
 * (play along · listen · download · score · record) along the bottom. The bar is
 * built by the caller and passed in, so this stays pure presentation.
 *
 * OSMD wraps each page in a `div#osmdCanvasPageN` holding an `svg#osmdSvgPageN`.
 * The wrapper divs are the flex items — we size THOSE to a full screen each
 * (left unstyled they collapse to content and all pages tile onto one screen),
 * and scale the inner svg to fit via an added viewBox (OSMD draws at absolute px
 * with none, so CSS width alone wouldn't scale the content).
 */

// Note-size presets: page width in OSMD layout units. Pages take the viewport's
// aspect ratio, so a NARROWER page fits fewer measures and — scaled up to fill
// the screen — draws bigger notes. Fewer units ⇒ bigger, more readable notes.
const SCALES = [
  { label: "A", units: 200 }, // most music per page (smallest notes)
  { label: "AA", units: 140 },
  { label: "AAA", units: 95 }, // biggest, most readable notes
];
const DEFAULT_SCALE = 1;

export function FullscreenScore({
  musicXmlUrl,
  bar,
  onClose,
}: {
  musicXmlUrl: string;
  /** The bottom action bar (built by the caller from its own handlers). */
  bar: ReactNode;
  onClose: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [chrome, setChrome] = useState(true);
  const [scaleIdx, setScaleIdx] = useState(DEFAULT_SCALE);

  // Page format string for a note-size preset: width in units, height scaled to
  // the viewport's aspect ratio so each page fills the screen.
  const fmtFor = (units: number) => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    return `${units}x${Math.round(units * (vh / vw))}`;
  };

  // Size each page wrapper to a full screen (the flex items) and scale the svg
  // inside to fit. Re-run after every render — OSMD rebuilds these each time.
  const fitPages = () => {
    const host = hostRef.current;
    if (!host) return;
    host.querySelectorAll<HTMLElement>('[id^="osmdCanvasPage"]').forEach((w) => {
      Object.assign(w.style, {
        flex: "0 0 100%",
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        scrollSnapAlign: "center",
        scrollSnapStop: "always",
        background: "#fff",
        overflow: "hidden",
      });
    });
    const svgs = host.querySelectorAll<SVGSVGElement>('[id^="osmdSvgPage"]');
    svgs.forEach((svg) => {
      const w = svg.width.baseVal.value || parseFloat(svg.getAttribute("width") || "0");
      const h = svg.height.baseVal.value || parseFloat(svg.getAttribute("height") || "0");
      if (w > 0 && h > 0 && !svg.getAttribute("viewBox")) {
        svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      }
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      Object.assign(svg.style, { width: "100%", height: "100%", display: "block" });
    });
    setPages(svgs.length);
  };

  // Re-paginate at a new note size (the score is already loaded — no re-fetch).
  const applyScale = (idx: number) => {
    const osmd = osmdRef.current;
    if (!osmd || !loadedRef.current) return;
    setScaleIdx(idx);
    try {
      osmd.setOptions({ pageFormat: fmtFor(SCALES[idx].units) });
      osmd.render();
      fitPages();
      if (hostRef.current) hostRef.current.scrollLeft = 0;
      setPage(1);
    } catch {
      /* a render during teardown is harmless */
    }
  };

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    setLoading(true);
    setError(null);
    loadedRef.current = false;
    const osmd = new OpenSheetMusicDisplay(host, {
      autoResize: false,
      backend: "svg",
      drawingParameters: "compact",
      drawTitle: false,
      pageFormat: fmtFor(SCALES[DEFAULT_SCALE].units),
    });
    osmdRef.current = osmd;

    (async () => {
      try {
        // ponytail: plain fetch (HTTP-cached; the inline ScoreView already loaded
        // this URL before fullscreen can be opened) rather than wiring into
        // ScoreView's in-memory cache — keeps this self-contained to the section.
        const r = await fetch(musicXmlUrl);
        if (!r.ok) throw new Error(`could not load MusicXML (${r.status})`);
        const xml = await r.text();
        if (cancelled) return;
        await osmd.load(xml);
        if (cancelled) return;
        loadedRef.current = true;
        const prog = renderProgressively(osmd, fitPages);
        await prog.done;
        if (cancelled) return;
        fitPages();
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [musicXmlUrl]);

  // Esc to exit; lock background scroll while the overlay is up.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  const onScroll = () => {
    const host = hostRef.current;
    if (!host || !host.clientWidth) return;
    const p = Math.round(host.scrollLeft / host.clientWidth) + 1;
    setPage((cur) => (cur === p ? cur : p));
  };

  const hidden = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  return createPortal(
    // Tapping anywhere (that isn't a swipe, a control, or the bar) toggles chrome.
    <div style={overlayStyle} onClick={() => setChrome((c) => !c)}>
      <div ref={hostRef} style={pagesStyle} onScroll={onScroll} />

      {loading && (
        <div style={centerStyle} className="omr-status">
          <span className="spinner" /> Loading notation…
        </div>
      )}
      {error && (
        <p style={centerStyle} className="status-bad mono">
          Could not render score: {error}
        </p>
      )}

      <button
        aria-label="Change notation size"
        title="Notation size"
        style={hidden(scaleBtnStyle)}
        onClick={(e) => {
          e.stopPropagation();
          applyScale((scaleIdx + 1) % SCALES.length);
        }}
      >
        {SCALES[scaleIdx].label}
      </button>

      {pages > 1 && (
        <span style={hidden(pageCountStyle)}>
          {page} / {pages}
        </span>
      )}

      <button
        aria-label="Exit full screen"
        style={hidden(closeStyle)}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        ✕
      </button>

      <div style={hidden(barStyle)} onClick={(e) => e.stopPropagation()}>
        {bar}
      </div>
    </div>,
    document.body,
  );
}

const overlayStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  background: "#fff",
  overflow: "hidden",
};

const pagesStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  overflowX: "auto",
  overflowY: "hidden",
  scrollSnapType: "x mandatory",
  WebkitOverflowScrolling: "touch",
};

const centerStyle: CSSProperties = {
  position: "absolute",
  top: "50%",
  left: "50%",
  transform: "translate(-50%, -50%)",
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

const barStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 1001,
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  alignItems: "center",
  justifyContent: "center",
  padding: 12,
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
  background: "rgba(0,0,0,.6)",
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
  transition: "opacity .2s",
};
