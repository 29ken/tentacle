import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import {
  hideCursor,
  placeCursorAtBeat,
  renderProgressively,
  type ProgressiveRender,
} from "../ui/osmdView.ts";
import { ListenButton } from "../live/ListenButton.tsx";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { readPersistedXml, writePersistedXml } from "../omr/xmlStore.ts";
import { useDownloads } from "../state/useDownloads.ts";
import type { AnalyzeTarget } from "../api/client.ts";

/**
 * Full-screen, page-flipping sheet-music reader for a library piece.
 *
 * Each page is sized to exactly fill the screen via OSMD's zoom (page-width units
 * decide note size; zoom maps that page to the viewport in pixels), so nothing is
 * scaled by CSS and nothing is clipped. OSMD stacks its pages vertically and pins
 * its playback cursor to the *container's* coordinate space, so we page VERTICALLY
 * with scroll-snap — that keeps the cursor correctly placed and lets playback
 * auto-flip to the next page by scrolling to the cursor's page.
 *
 * A single tap toggles the chrome: ✕ (top-right) to exit, an A/AA/AAA button
 * (top-left) to resize the notation, a page counter, and the action bar
 * (play along · listen · download · score · record) along the bottom. Pressing
 * Listen plays the melody with a moving bar and turns pages as it goes.
 */

// Note-size presets: page width in OSMD units. Pages fill the screen, so a
// NARROWER page fits fewer measures and draws bigger notes. Fewer units ⇒ bigger.
const SCALES = [
  { label: "A", units: 200 }, // most music per page (smallest notes)
  { label: "AA", units: 140 },
  { label: "AAA", units: 95 }, // biggest, most readable notes
];
// OSMD's cursor positions itself at 10px·zoom per unit, so the page→pixel mapping
// must use the same 10 for the cursor to land on the notation.
const UNIT_PX = 10;

/**
 * Rendered fullscreen SVG by piece+size+direction, so reopening a recently-viewed
 * score (or a size you've already used) paints instantly instead of re-laying-out.
 * ~20 pieces × 3 sizes; LRU-evicted (each entry is a large SVG string).
 */
const fsRenderCache = new Map<string, string>();
const FS_RENDER_CACHE_MAX = 60;
function cacheFsRender(key: string, svg: string): void {
  fsRenderCache.delete(key);
  fsRenderCache.set(key, svg);
  if (fsRenderCache.size > FS_RENDER_CACHE_MAX) {
    const oldest = fsRenderCache.keys().next().value;
    if (oldest !== undefined) fsRenderCache.delete(oldest);
  }
}

export function FullscreenScore({
  musicXmlUrl,
  listen,
  downloadUrl,
  onPlayAlong,
  onScore,
  onClose,
}: {
  musicXmlUrl: string;
  /** What the in-reader Listen button should play. */
  listen: { target: AnalyzeTarget; title: string; tempoMap?: [number, number][] };
  downloadUrl: string;
  /** Leave the reader for the live play-along screen. */
  onPlayAlong: () => void;
  /** Leave the reader for the score-a-recording screen (upload or record a take). */
  onScore: () => void;
  onClose: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const snapshotRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  // In-flight progressive render, so leaving mid-render can abort it — otherwise the
  // background whole-score pass keeps seizing the thread after unmount and the app
  // freezes while the user is trying to navigate away.
  const progRef = useRef<ProgressiveRender | null>(null);
  // Last page the Listen auto-flip scrolled to, so we animate a page turn only when
  // the beat actually crosses onto a new page — not once per note on the same page
  // (which would restart the smooth-scroll every note and stutter). -1 = stopped.
  const lastFollowPageRef = useRef(-1);
  const [loading, setLoading] = useState(true);
  // Whole-score render progress (0..1). The cover stays up until it's 1 so the user
  // never sees the janky partial render — just a progress bar — then the sheet appears.
  const [renderPct, setRenderPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [chrome, setChrome] = useState(true);
  // Seed from the saved default so the size the player last picked opens by default.
  const [scaleIdx, setScaleIdx] = useState(() => useSheetPrefs.getState().sizeIdx);
  // Page-turn axis, fixed for this reader session (changing it in Settings applies on
  // next open). Horizontal = swipe ←→; vertical = OSMD's native ↕ stacking.
  // ⚠️ Horizontal lays OSMD's vertical pages sideways + remaps the cursor — needs
  //    on-device tuning (scroll-snap on absolute pages, cursor left/top remap).
  const [horizontal] = useState(() => useSheetPrefs.getState().direction === "horizontal");

  // Page format + zoom for a note-size preset: a page takes the *visible* area's
  // aspect ratio (the host, already inset by the safe-area padding below), and
  // zoom maps that page to exactly that many pixels — so nothing is clipped by
  // the notch/status bar at the top or the home indicator at the bottom.
  const layoutFor = (units: number) => {
    const host = hostRef.current;
    const vw = host?.clientWidth || window.innerWidth || 1;
    const vh = host?.clientHeight || window.innerHeight || 1;
    return {
      pageFormat: `${units}x${Math.round(units * (vh / vw))}`,
      zoom: vw / (units * UNIT_PX),
    };
  };

  // Snap each page (OSMD's wrapper divs) to a screenful. Re-run after every
  // render — OSMD rebuilds the page divs each time.
  const fitPages = () => {
    const host = hostRef.current;
    if (!host) return;
    const wraps = host.querySelectorAll<HTMLElement>('[id^="osmdCanvasPage"]');
    wraps.forEach((w, i) => {
      if (horizontal) {
        // Lay OSMD's vertically-stacked pages side by side so a ←→ swipe turns pages.
        Object.assign(w.style, {
          position: "absolute",
          top: "0",
          left: `${i * 100}%`,
          width: "100%",
          height: "100%",
          display: "flex",
          // Top-align (not center): if OSMD draws a page marginally taller than the
          // viewport, centering clips the TOP of the staff — top-align keeps it visible.
          alignItems: "flex-start",
          justifyContent: "center",
          scrollSnapAlign: "start",
          scrollSnapStop: "always",
          margin: "0",
        });
      } else {
        Object.assign(w.style, { scrollSnapAlign: "start", scrollSnapStop: "always", margin: "0 auto" });
      }
    });
    setPages(wraps.length);
  };

  // Re-paginate at a new note size (the score is already loaded — no re-fetch).
  const applyScale = (idx: number) => {
    const osmd = osmdRef.current;
    if (!osmd || !loadedRef.current) return;
    setScaleIdx(idx);
    useSheetPrefs.getState().setSizeIdx(idx); // remember it as the default
    try {
      const { pageFormat, zoom } = layoutFor(SCALES[idx].units);
      osmd.setOptions({ pageFormat });
      osmd.zoom = zoom;
      osmd.render();
      fitPages();
      if (hostRef.current) {
        // Cache this size too, so reopening the piece at it is instant.
        cacheFsRender(`${musicXmlUrl}|${idx}|${horizontal ? "h" : "v"}`, hostRef.current.innerHTML);
        hostRef.current.scrollTop = 0;
        hostRef.current.scrollLeft = 0;
      }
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
    const init = layoutFor(SCALES[useSheetPrefs.getState().sizeIdx].units);
    const osmd = new OpenSheetMusicDisplay(host, {
      autoResize: false,
      backend: "svg",
      drawingParameters: "compact",
      drawTitle: false,
      pageFormat: init.pageFormat,
      // A bold, clearly-visible playback line for Listen (the default cursor is a
      // faint highlight). follow:false — we page-snap to it ourselves in followBeat.
      cursorsOptions: [{ type: 0, color: "#2563eb", alpha: 0.35, follow: false }],
    });
    osmdRef.current = osmd;

    (async () => {
      try {
        // Read through the durable tiers the inline ScoreView already warmed —
        // persisted view cache, then the non-evicting downloads bucket — before the
        // network, so fullscreen reuses the cached file and opens offline for
        // downloaded pieces (a plain fetch did neither).
        const xml =
          (await readPersistedXml(musicXmlUrl)) ??
          (await useDownloads.getState().pinnedXml(musicXmlUrl)) ??
          (await (async () => {
            const r = await fetch(musicXmlUrl);
            if (!r.ok) throw new Error(`could not load MusicXML (${r.status})`);
            const t = await r.text();
            void writePersistedXml(musicXmlUrl, t);
            return t;
          })());
        if (cancelled) return;
        await osmd.load(xml);
        if (cancelled) return;
        loadedRef.current = true;
        osmd.zoom = init.zoom;
        // Instant reopen: if this exact piece+size+direction was rendered before, paint
        // the cached SVG at once (no cover) while OSMD re-lays-out behind it for Listen.
        const cacheKey = `${musicXmlUrl}|${useSheetPrefs.getState().sizeIdx}|${horizontal ? "h" : "v"}`;
        const cached = fsRenderCache.get(cacheKey);
        if (cached && snapshotRef.current) {
          snapshotRef.current.innerHTML = cached;
          snapshotRef.current.style.display = "block";
          setLoading(false); // drop the cover — the sheet is on screen immediately
        }
        // Otherwise render the whole score behind the opaque cover + progress bar (the
        // user OK'd the wait), so they never see the janky partial layout. Via progRef.
        const prog = renderProgressively(osmd, {
          onChunk: fitPages,
          viewportEl: host,
          onProgress: (f) => {
            if (!cancelled) setRenderPct(f);
          },
        });
        progRef.current = prog;
        await prog.complete; // hold the cover until every page is laid out
        if (cancelled) return;
        fitPages(); // now all pages exist → correct page count
        cacheFsRender(cacheKey, host.innerHTML); // remember this render for instant reopen
        if (snapshotRef.current) {
          snapshotRef.current.innerHTML = ""; // live host takes over
          snapshotRef.current.style.display = "none";
        }
        setLoading(false); // lift the cover — the finished sheet appears
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      progRef.current?.cancel(); // stop the background render so leaving is instant
      progRef.current = null;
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

  // Move the playback bar to `beat` and turn to the page it's on, so the reader
  // can keep playing without scrolling by hand. null = playback stopped.
  const followBeat = (beat: number | null) => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !loadedRef.current) return;
    if (beat == null) {
      hideCursor(osmd);
      lastFollowPageRef.current = -1; // reset so a restart re-scrolls to the cursor page
      return;
    }
    placeCursorAtBeat(osmd, beat, false);
    const el = (osmd as unknown as { cursor?: { cursorElement?: HTMLElement } }).cursor
      ?.cursorElement;
    if (!el || !host || !host.clientHeight) return;
    const ph = host.clientHeight;
    const top = parseFloat(el.style.top) || 0;
    const pageIdx = Math.floor(top / ph);
    // The cursor bar moves within the page every note; only the page-turn scroll is
    // gated on actually crossing to a new page.
    const turned = pageIdx !== lastFollowPageRef.current;
    if (horizontal) {
      // OSMD placed the cursor in its vertical page-stack coordinate; move it onto the
      // sideways page it belongs to, then flip to that page. ⚠️ verify left/top on device.
      const pw = host.clientWidth || 1;
      const left = parseFloat(el.style.left) || 0;
      el.style.left = `${pageIdx * pw + left}px`;
      el.style.top = `${top - pageIdx * ph}px`;
      if (turned) host.scrollTo({ left: pageIdx * pw, behavior: "smooth" });
    } else if (turned) {
      host.scrollTo({ top: pageIdx * ph, behavior: "smooth" });
    }
    lastFollowPageRef.current = pageIdx;
  };

  const onScroll = () => {
    const host = hostRef.current;
    if (!host) return;
    const span = horizontal ? host.clientWidth : host.clientHeight;
    const pos = horizontal ? host.scrollLeft : host.scrollTop;
    if (!span) return;
    const p = Math.round(pos / span) + 1;
    setPage((cur) => (cur === p ? cur : p));
  };

  const hidden = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  return createPortal(
    // Tapping anywhere (that isn't a swipe, a control, or the bar) toggles chrome.
    <div style={overlayStyle} onClick={() => setChrome((c) => !c)}>
      <div ref={hostRef} style={horizontal ? pagesStyleH : pagesStyle} onScroll={onScroll} />
      {/* Instant-reopen placeholder: the cached SVG for this piece/size, shown over the
          host while OSMD re-lays-out behind it, then cleared. pointer-events none. */}
      <div ref={snapshotRef} aria-hidden style={snapshotStyle} />

      {loading && !error && (
        // Opaque cover over the render + a progress bar, so the user watches a clean
        // "Rendering… 42%" instead of the notation flickering in. Cancel is the escape
        // hatch (aborts the render on unmount).
        <div style={coverStyle} onClick={(e) => e.stopPropagation()}>
          <span className="spinner" />
          <div style={{ fontWeight: 700, fontSize: "1.05rem" }}>Rendering…</div>
          <div style={barTrackStyle}>
            <div style={{ ...barFillStyle, width: `${Math.round(renderPct * 100)}%` }} />
          </div>
          <div className="mono" style={{ fontSize: "0.9rem" }}>{Math.round(renderPct * 100)}%</div>
          <div style={{ fontSize: "0.8rem", opacity: 0.6, maxWidth: 260, textAlign: "center" }}>
            Please stay on this screen while a large score renders.
          </div>
          <button className="text-btn" onClick={onClose} style={{ marginTop: 8 }}>
            Cancel
          </button>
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
        <button className="primary" onClick={onPlayAlong}>
          ▶ Play along
        </button>
        <ListenButton
          target={listen.target}
          title={listen.title}
          tempoMap={listen.tempoMap}
          label="Listen"
          onBeat={followBeat}
        />
        <a
          className="text-btn"
          style={{ color: "#fff" }}
          href={downloadUrl}
          target="_blank"
          rel="noreferrer"
          download
        >
          Download
        </a>
        <button className="tonal" onClick={onScore}>
          Score
        </button>
        <button className="tonal" onClick={onScore}>
          Record
        </button>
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
  boxSizing: "border-box",
  // Keep the notation clear of the notch/status bar (top) and home indicator
  // (bottom); the chrome sits over this padding, not over the music.
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 16px)",
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
  paddingLeft: "env(safe-area-inset-left, 0px)",
  paddingRight: "env(safe-area-inset-right, 0px)",
};

const pagesStyle: CSSProperties = {
  position: "relative",
  width: "100%",
  height: "100%",
  overflowX: "hidden",
  overflowY: "auto",
  scrollSnapType: "y mandatory",
  WebkitOverflowScrolling: "touch",
};

// Horizontal (←→ swipe) variant: pages are laid side by side (see fitPages) and the
// container scrolls/snaps on the x-axis. ⚠️ scroll-snap over absolutely-positioned
// pages needs on-device verification.
const pagesStyleH: CSSProperties = {
  position: "relative",
  width: "100%",
  height: "100%",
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

// Cached-render placeholder: covers the host (white) so the re-render behind it isn't
// seen; below the chrome, and click-through so taps still toggle chrome.
const snapshotStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  overflow: "hidden",
  pointerEvents: "none",
  background: "#fff",
  // No z-index: DOM order (host → snapshot → chrome) stacks it over the host but under
  // the chrome buttons, so ✕ / controls stay visible during the behind-render.
  display: "none", // shown only while a cached SVG is painted into it
};

// Opaque render cover: sits above the notation AND the chrome (so ✕ can't be tapped
// mid-render — Cancel is the deliberate escape), showing only the progress bar.
const coverStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 1002,
  background: "#fff",
  color: "#111",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 12,
  padding: 24,
};
const barTrackStyle: CSSProperties = {
  width: "min(280px, 70vw)",
  height: 8,
  borderRadius: 4,
  background: "rgba(0,0,0,0.12)",
  overflow: "hidden",
};
const barFillStyle: CSSProperties = {
  height: "100%",
  background: "#2563eb",
  borderRadius: 4,
  transition: "width 0.2s ease",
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
