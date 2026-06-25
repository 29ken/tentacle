import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { renderProgressively } from "../ui/osmdView.ts";

/**
 * Full-screen, swipe-paged sheet-music reader for a library piece.
 *
 * Renders the MusicXML in OSMD's *paged* mode — one `<svg id="osmdSvgPageN">` per
 * page — and lays those pages out in a horizontal CSS scroll-snap strip, so a
 * swipe flips one page at a time with no gesture code of our own. A single tap
 * toggles the chrome: an ✕ (top corner) to exit and the action bar (play along,
 * listen, download, score, record) along the bottom. The bar itself is built by
 * the caller and passed in, so this stays pure presentation.
 *
 * Pages are given the viewport's aspect ratio (PAGE_WIDTH_UNITS drives how many
 * measures land on a line, i.e. note size) and scaled to fill the screen via an
 * added SVG viewBox — OSMD draws at absolute px with none, so CSS width alone
 * wouldn't scale the content.
 */

// ponytail: the one calibration knob — page width in OSMD layout units. Smaller =
// fewer measures per line = bigger notes once a page is scaled to a phone screen.
const PAGE_WIDTH_UNITS = 140;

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  const [chrome, setChrome] = useState(true);

  // Make each OSMD page-SVG fill one swipe slot. OSMD draws pages at absolute px
  // with no viewBox, so we add one (from its width/height) and let
  // preserveAspectRatio scale it. Re-run after every render — OSMD rebuilds the
  // page <svg>s each time, dropping our inline styles.
  const fitPages = () => {
    const host = hostRef.current;
    if (!host) return;
    const svgs = host.querySelectorAll<SVGSVGElement>('svg[id^="osmdSvgPage"]');
    svgs.forEach((svg) => {
      const w = svg.width.baseVal.value || parseFloat(svg.getAttribute("width") || "0");
      const h = svg.height.baseVal.value || parseFloat(svg.getAttribute("height") || "0");
      if (w > 0 && h > 0 && !svg.getAttribute("viewBox")) {
        svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      }
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      Object.assign(svg.style, {
        flex: "0 0 100%",
        width: "100%",
        height: "100%",
        scrollSnapAlign: "center",
        scrollSnapStop: "always",
        background: "#fff",
      });
    });
    setPages(svgs.length);
  };

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    setLoading(true);
    setError(null);
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const osmd = new OpenSheetMusicDisplay(host, {
      autoResize: false,
      backend: "svg",
      drawingParameters: "compact",
      drawTitle: false,
      // Pages take the viewport's aspect ratio so each one fills the screen.
      pageFormat: `${PAGE_WIDTH_UNITS}x${Math.round(PAGE_WIDTH_UNITS * (vh / vw))}`,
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

  const hidden = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  return createPortal(
    // Tapping anywhere (that isn't a swipe, the ✕, or the bar) toggles the chrome.
    <div style={overlayStyle} onClick={() => setChrome((c) => !c)}>
      <div ref={hostRef} style={pagesStyle} />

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

      {pages > 1 && (
        <span style={hidden(pageCountStyle)}>{pages} pages · swipe ↔</span>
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

const closeStyle: CSSProperties = {
  position: "absolute",
  top: "calc(env(safe-area-inset-top, 0px) + 10px)",
  right: "calc(env(safe-area-inset-right, 0px) + 10px)",
  zIndex: 1002,
  width: 44,
  height: 44,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "rgba(0,0,0,.6)",
  color: "#fff",
  fontSize: 20,
  lineHeight: 1,
  cursor: "pointer",
  transition: "opacity .2s",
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
  fontSize: 12,
  color: "#fff",
  background: "rgba(0,0,0,.5)",
  padding: "4px 10px",
  borderRadius: 999,
  pointerEvents: "none",
  transition: "opacity .2s",
};
