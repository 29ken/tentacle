import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import {
  hideCursor,
  placeCursorAtBeat,
  renderProgressively,
  type ProgressiveRender,
} from "../ui/osmdView.ts";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { playTimelineFromResponse, type PlayTimeline } from "../live/timeline.ts";
import { beatAtPoint } from "../ui/osmdGeom.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { readPersistedXml, writePersistedXml } from "../omr/xmlStore.ts";
import { readRender, writeRender } from "../omr/renderStore.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { api, type AnalyzeTarget } from "../api/client.ts";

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
/** Seconds from the top of the piece to `beat`, honoring mid-piece tempo changes. */
function secondsAt(beat: number, bpm: number, tempoMap?: [number, number][]): number {
  const map: [number, number][] = tempoMap?.length ? tempoMap : [[0, bpm]];
  let secs = 0;
  for (let i = 0; i < map.length; i++) {
    const [b0, tempo] = map[i];
    if (beat <= b0) break;
    const next = i + 1 < map.length ? map[i + 1][0] : Infinity;
    const b1 = Math.min(next, beat);
    secs += ((b1 - b0) * 60) / (tempo || bpm || 100);
    if (b1 >= beat) break;
  }
  return secs;
}

/** m:ss, the way a player expects to read a duration. */
function fmtTime(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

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
  // Cached-render overlay. Kept strictly OUTSIDE OSMD's container (see paintCached).
  const snapshotRef = useRef<HTMLDivElement>(null);
  const renderSeqRef = useRef(0); // only the newest renderAt may write the cache / go ready
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  // The MusicXML, kept so a cache-painted view can lazily load OSMD only if Listen is
  // used. `osmdReady` = OSMD is laid out for the current view (required for the cursor).
  const xmlRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const listenRef = useRef<ListenHandle>(null);
  const pendingListenRef = useRef(false);
  const pendingSeekRef = useRef(0); // beat to start at once the on-demand render lands
  const [osmdReady, setOsmdReady] = useState(false);
  // OSMD's OWN vertical-stack page offsets, captured right after each render (before
  // fitPages repositions them for horizontal). followBeat maps a cursor y — which OSMD
  // computes in that space — to a page. Assuming "page height == viewport height" was
  // wrong (page margins change it), which is why the auto page-turn never fired.
  const pageTopsRef = useRef<number[]>([]);
  const seekDragRef = useRef(false);
  // Playback transport (play/pause + scrubber + duration), driven through listenRef.
  const [timeline, setTimeline] = useState<PlayTimeline | null>(null);
  const [playing, setPlaying] = useState(false);
  const [beat, setBeat] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null); // non-null while dragging
  const scrubbingRef = useRef(false); // finger is down on the scrubber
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
    // Capture OSMD's natural stacked offsets BEFORE we reposition anything. Right after a
    // render the pages are still stacked, so this is their true geometry; keep the last
    // good reading (a cache-painted DOM already has our styles baked in).
    const tops = Array.from(wraps).map((w) => w.offsetTop);
    if (wraps.length <= 1 || tops.some((t) => t > 0)) pageTopsRef.current = tops;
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

  // A render is only valid for the exact viewport it was laid out for (pageFormat + zoom
  // are derived from the host's pixel size), so the VIEWPORT is part of the key —
  // otherwise a rotation would paint a mis-sized sheet from cache.
  const cacheKeyFor = (idx: number) => {
    const host = hostRef.current;
    const vw = host?.clientWidth || 0;
    const vh = host?.clientHeight || 0;
    return `${musicXmlUrl}|${idx}|${horizontal ? "h" : "v"}|${vw}x${vh}`;
  };

  /** Memory first, then disk (survives the app being killed). */
  const loadCachedRender = async (idx: number): Promise<string | null> => {
    const key = cacheKeyFor(idx);
    const inMemory = fsRenderCache.get(key);
    if (inMemory) return inMemory;
    const onDisk = await readRender(key);
    if (onDisk) cacheFsRender(key, onDisk); // promote back into memory
    return onDisk;
  };

  /**
   * Show a previously-cached render — instant, no OSMD work (so no parse/render freeze).
   *
   * It goes into a SEPARATE overlay div, never into OSMD's own container: OSMD only
   * clears the container if a drawer already exists, so on its FIRST render it *appends*
   * — painting the cache into the host meant a later render stacked a second copy of the
   * score under it (and cached that doubled markup). The overlay also keeps the live
   * cursor (which lives inside OSMD's page div) from being wiped.
   */
  const paintCached = (idx: number, cachedSvg: string) => {
    const snap = snapshotRef.current;
    if (!snap) return;
    setScaleIdx(idx);
    useSheetPrefs.getState().setSizeIdx(idx);
    snap.innerHTML = cachedSvg;
    snap.scrollTop = 0;
    snap.scrollLeft = 0;
    setPages(snap.querySelectorAll('[id^="osmdCanvasPage"]').length);
    setPage(1);
    setOsmdReady(false); // OSMD isn't laid out — Listen renders it on demand
    setLoading(false);
  };

  // Load OSMD (once) + render at note-size `idx` behind the cover + progress bar, then
  // cache the result. This is the ONLY path that pays the parse/layout cost.
  const renderAt = async (idx: number): Promise<void> => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host || xmlRef.current == null) return;
    // Supersede any render already in flight (e.g. the user taps a new note size while
    // one is running): two renderProgressively loops on one OSMD instance interleave
    // their drawUpToMeasureNumber windows and cache each other's SVG under the wrong key.
    progRef.current?.cancel();
    progRef.current = null;
    const seq = ++renderSeqRef.current;
    setScaleIdx(idx);
    useSheetPrefs.getState().setSizeIdx(idx);
    setRenderPct(0);
    setLoading(true);
    try {
      if (!loadedRef.current) {
        await osmd.load(xmlRef.current); // the big synchronous parse — behind the cover
        if (!mountedRef.current || seq !== renderSeqRef.current) return;
        loadedRef.current = true;
      }
      const { pageFormat, zoom } = layoutFor(SCALES[idx].units);
      osmd.setOptions({ pageFormat });
      osmd.zoom = zoom;
      const prog = renderProgressively(osmd, {
        onChunk: fitPages,
        viewportEl: host,
        onProgress: (f) => {
          if (mountedRef.current && seq === renderSeqRef.current) setRenderPct(f);
        },
      });
      progRef.current = prog;
      await prog.complete;
      if (!mountedRef.current || seq !== renderSeqRef.current) return; // a newer render won
      fitPages();
      const key = cacheKeyFor(idx);
      cacheFsRender(key, host.innerHTML);
      // Persist it too, so this render survives the app being killed (fire-and-forget —
      // gzip + write must never hold up showing the sheet).
      void writeRender(key, host.innerHTML);
      // The live OSMD render takes over from the cached image.
      if (snapshotRef.current) snapshotRef.current.innerHTML = "";
      host.scrollTop = 0;
      host.scrollLeft = 0;
      setPage(1);
      setOsmdReady(true);
      setLoading(false);
    } catch (e) {
      if (mountedRef.current && seq === renderSeqRef.current) {
        // Don't leave a queued play armed — a LATER successful render would otherwise
        // flip osmdReady and start playback out of nowhere.
        pendingListenRef.current = false;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      }
    }
  };

  // Re-paginate at a new note size: instant from cache (memory or disk), else a real render.
  const applyScale = (idx: number) => {
    // Re-laying-out (or swapping to a cached image) destroys the playback line, so stop
    // playback rather than leaving audio running with no cursor.
    listenRef.current?.stop();
    void (async () => {
      const cached = await loadCachedRender(idx);
      if (!mountedRef.current) return;
      if (cached) paintCached(idx, cached);
      else void renderAt(idx);
    })();
  };

  // Ensure OSMD is laid out (needed for the Listen cursor) — renders on demand if the
  // view is currently showing a cached image.
  const ensureRendered = async (): Promise<void> => {
    if (osmdReady) return;
    await renderAt(scaleIdx);
  };

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return; // no cleanup registered on this path — set mountedRef AFTER it
    mountedRef.current = true;
    setLoading(true);
    setError(null);
    setOsmdReady(false);
    loadedRef.current = false;
    const initIdx = useSheetPrefs.getState().sizeIdx;
    const osmd = new OpenSheetMusicDisplay(host, {
      autoResize: false,
      backend: "svg",
      drawingParameters: "compact",
      drawTitle: false,
      pageFormat: layoutFor(SCALES[initIdx].units).pageFormat,
      // type 1 = CursorType.ThinLeft — a thin vertical LINE at the play position, not
      // the default translucent highlight box. follow:false — we page-turn ourselves.
      cursorsOptions: [{ type: 1, color: "#2563eb", alpha: 1, follow: false }],
    });
    // "compact" drawing zeroes the page margins, so the top staff line sits flush to the
    // page edge and anything above it (high notes, ledger lines) gets clipped. Give a
    // little top+bottom breathing room back. (OSMD units; ~10px·zoom each.)
    try {
      const rules = (osmd as unknown as { EngravingRules?: Record<string, number> }).EngravingRules;
      if (rules) {
        rules.PageTopMargin = 2.5;
        rules.PageBottomMargin = 2.5;
      }
    } catch {
      /* older OSMD without these rules — harmless */
    }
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
        xmlRef.current = xml;
        // Instant reopen: if we rendered this exact piece+size+direction+viewport before,
        // paint that SVG straight in — no parse, no render, no freeze. Checks memory first,
        // then disk, so it still lands after iOS has killed and relaunched the app.
        // Otherwise pay the parse + layout once, behind the cover + progress bar.
        const cached = await loadCachedRender(initIdx);
        if (cancelled) return;
        if (cached) paintCached(initIdx, cached);
        else await renderAt(initIdx);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      mountedRef.current = false;
      progRef.current?.cancel(); // stop the background render so leaving is instant
      progRef.current = null;
    };
  }, [musicXmlUrl]);

  // If the user hit play while a cached image was showing, start once the on-demand
  // render has laid OSMD out (so the line has a score to sit on).
  useEffect(() => {
    if (!osmdReady || !pendingListenRef.current) return;
    pendingListenRef.current = false;
    const from = pendingSeekRef.current;
    pendingSeekRef.current = 0;
    const id = window.setTimeout(() => listenRef.current?.playFrom(Math.max(0, from)), 0);
    return () => window.clearTimeout(id);
  }, [osmdReady]);

  // Safety net: if a drag ends off the thumb, the input's own pointerup may never fire —
  // `scrub` would stay pinned and the bar would look frozen. Commit on any global release.
  useEffect(() => {
    if (!scrubbingRef.current) return;
    const done = () => commitScrub();
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
    return () => {
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrub]);

  // Fetch the note timeline up front so the transport can show a real duration before
  // you press play (cached by the API client / offline downloads, so usually instant).
  const pieceKey =
    typeof listen.target === "string"
      ? listen.target
      : `${listen.target.source}:${listen.target.id}`;
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const data = await api.getTimeline(listen.target);
        if (alive) setTimeline(playTimelineFromResponse(listen.title, data));
      } catch {
        /* no timeline → the transport just can't show a duration */
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pieceKey]);

  const totalBeats = timeline?.totalBeats ?? 0;
  const bpm = timeline?.bpm ?? 100;
  const effTempoMap = listen.tempoMap ?? timeline?.tempoMap;
  const shownBeat = Math.min(scrub ?? beat, totalBeats || Infinity);
  const durationS = timeline ? secondsAt(totalBeats, bpm, effTempoMap) : 0;
  const currentS = timeline ? secondsAt(shownBeat, bpm, effTempoMap) : 0;

  /** Start (or restart) playback at a beat. Renders OSMD first if we're showing a
   *  cached image, so the playback line has a laid-out score to move over. */
  const startFrom = async (b: number): Promise<void> => {
    if (!osmdReady) {
      pendingSeekRef.current = Math.max(0, b);
      pendingListenRef.current = true;
      await ensureRendered();
      return; // the effect above starts playback once OSMD is ready
    }
    listenRef.current?.playFrom(Math.max(0, b));
  };

  const togglePlay = () => {
    if (playing) {
      listenRef.current?.stop();
      return;
    }
    // Replay from the top when we're parked at the end. Compare against the LAST NOTE'S
    // START, not totalBeats: `beat` is fed from each note's beatStart, so after the final
    // note it sits one note-duration short of totalBeats and never satisfied `>= total`.
    const lastNoteBeat = timeline?.notes.length
      ? timeline.notes[timeline.notes.length - 1].beatStart
      : 0;
    void startFrom(lastNoteBeat > 0 && beat >= lastNoteBeat - 1e-6 ? 0 : beat);
  };

  const commitScrub = () => {
    if (!scrubbingRef.current && scrub == null) return;
    scrubbingRef.current = false;
    const b = scrub;
    // Adopt the dropped position BEFORE clearing `scrub`, or the thumb snaps back to the
    // old beat while startFrom() (which may need a render first) gets going.
    if (b != null) setBeat(b);
    setScrub(null);
    if (b != null) void startFrom(b);
  };

  // Drag the playback LINE itself to scrub, and play from where you drop it.
  const onPointerDown = (e: React.PointerEvent) => {
    const cursorEl = (osmdRef.current as unknown as { cursor?: { cursorElement?: HTMLElement } })
      ?.cursor?.cursorElement;
    if (!osmdReady || !cursorEl || e.target !== cursorEl) return;
    seekDragRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.stopPropagation();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!seekDragRef.current || !osmd || !host) return;
    const b = beatAtPoint(osmd, host, e.clientX, e.clientY, page - 1);
    if (b != null) {
      setBeat(b);
      placeCursorAtBeat(osmd, b, false);
    }
    e.preventDefault();
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!seekDragRef.current) return;
    seekDragRef.current = false;
    e.stopPropagation(); // don't let the drop toggle the chrome
    if (!osmd || !host) return;
    const b = beatAtPoint(osmd, host, e.clientX, e.clientY, page - 1);
    if (b != null) void startFrom(b);
  };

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

  /** Place the playback line at `beat` and turn the page when it moves onto a new one. */
  const followBeat = (b: number | null) => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !loadedRef.current) return;
    if (b == null) {
      hideCursor(osmd);
      lastFollowPageRef.current = -1; // reset so a restart re-scrolls to the cursor page
      return;
    }
    // While the user is dragging the scrubber, don't let playback write the position —
    // it would fight the finger and snap the thumb back to the sounding note.
    if (!scrubbingRef.current) setBeat(b);
    const cursor = (osmd as unknown as {
      cursor?: { cursorElement?: HTMLElement; currentPageNumber?: number };
    }).cursor;
    placeCursorAtBeat(osmd, b, false);
    const el = cursor?.cursorElement;
    if (!el || !host || !host.clientHeight) return;
    // Make the line easy to grab and obviously draggable.
    el.style.touchAction = "none";
    el.style.cursor = "ew-resize";

    // ASK OSMD which page the cursor is on. Do NOT derive it from the cursor's `style.top`:
    // OSMD re-parents the cursor element INTO the current page div and writes a PAGE-LOCAL
    // top (it restarts near 0 on each page), so comparing it against container-space page
    // offsets always resolved to page 0 — which is why the page never turned.
    const pageIdx = Math.max(0, (cursor?.currentPageNumber ?? 1) - 1);
    const turned = pageIdx !== lastFollowPageRef.current;
    lastFollowPageRef.current = pageIdx;
    if (!turned) return; // the line moves within the page every note; only turn on a change

    // No coordinate remap: the cursor already lives inside the page div, so in horizontal
    // mode fitPages' `left: i*100%` carries it along automatically.
    if (horizontal) {
      host.scrollTo({ left: pageIdx * (host.clientWidth || 1), behavior: "smooth" });
    } else {
      host.scrollTo({ top: pageTopsRef.current[pageIdx] ?? 0, behavior: "smooth" });
    }
  };

  // Works for either scroller — the live OSMD host, or the cached-render overlay.
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const span = horizontal ? el.clientWidth : el.clientHeight;
    const pos = horizontal ? el.scrollLeft : el.scrollTop;
    if (!span) return;
    const p = Math.round(pos / span) + 1;
    setPage((cur) => (cur === p ? cur : p));
  };

  const hidden = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  return createPortal(
    // Tapping anywhere (that isn't a swipe, a control, or the bar) toggles chrome.
    <div style={overlayStyle} onClick={() => setChrome((c) => !c)}>
      <div
        ref={hostRef}
        style={horizontal ? pagesStyleH : pagesStyle}
        onScroll={onScroll}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (seekDragRef.current = false)}
      />
      {/* Cached-render overlay: shown instead of the live sheet until OSMD is laid out.
          Sits OVER the host (which stays measurable underneath so layoutFor works) and
          scrolls on its own, so reading a cached score costs no OSMD work at all. */}
      <div
        ref={snapshotRef}
        style={{
          ...(horizontal ? pagesStyleH : pagesStyle),
          position: "absolute",
          inset: 0,
          background: "#fff",
          display: osmdReady ? "none" : "block",
        }}
        onScroll={onScroll}
      />

      {loading && !error && (
        // Opaque cover over the render + a progress bar, so the user watches a clean
        // "Rendering… 42%" instead of the notation flickering in. Cancel is the escape
        // hatch (aborts the render on unmount).
        <div style={coverStyle} onClick={(e) => e.stopPropagation()}>
          <span className="spinner" />
          {/* Parsing (osmd.load) reports no progress, so show "Preparing…" until the
              layout pass starts driving the bar — honest rather than a stuck 0%. */}
          <div style={{ fontWeight: 700, fontSize: "1.05rem" }}>
            {renderPct > 0 ? "Rendering…" : "Preparing…"}
          </div>
          {renderPct > 0 && (
            <>
              <div style={barTrackStyle}>
                <div style={{ ...barFillStyle, width: `${Math.round(renderPct * 100)}%` }} />
              </div>
              <div className="mono" style={{ fontSize: "0.9rem" }}>{Math.round(renderPct * 100)}%</div>
            </>
          )}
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
        disabled={loading}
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
        {/* Headless playback engine — the transport below drives it through listenRef. */}
        <div style={{ display: "none" }}>
          {/* Deliberately NOT passed a `timeline` prop: ListenButton's effect depends on
              it and its cleanup STOPS playback, so handing it a timeline that arrives
              mid-song would cut the audio. It fetches (and caches) its own from `target`;
              `onTimeline` just tells us what it got, so the transport knows the duration
              even if our own fetch below never landed. */}
          <ListenButton
            ref={listenRef}
            target={listen.target}
            title={listen.title}
            tempoMap={listen.tempoMap}
            onBeat={followBeat}
            onPlayingChange={setPlaying}
            onTimeline={setTimeline}
          />
        </div>

        {/* Transport: play/pause · elapsed · scrubber · duration (drag to seek). */}
        <div style={transportRow}>
          <button
            className="tonal"
            style={playBtnStyle}
            onClick={togglePlay}
            disabled={loading}
            aria-label={playing ? "Pause" : "Play"}
          >
            {playing ? "⏸" : "▶"}
          </button>
          <span className="mono" style={timeTextStyle}>
            {fmtTime(currentS)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(totalBeats, 0.01)}
            step={0.01}
            value={shownBeat}
            // Enabled as soon as we know how long the piece is — from EITHER our own
            // fetch or ListenButton's (onTimeline). It used to hang off our fetch alone,
            // so the bar sat disabled (undraggable) while Listen happily played.
            disabled={totalBeats <= 0}
            aria-label="Seek"
            // Flag the drag so playback stops yanking the thumb (see followBeat). We do
            // NOT setPointerCapture or force touch-action here: a native range already
            // captures the pointer itself, and overriding that risks breaking iOS's own
            // slider handling — which is the behaviour we're trying to restore.
            onPointerDown={(e) => {
              scrubbingRef.current = true;
              e.stopPropagation();
            }}
            onChange={(e) => setScrub(Number(e.currentTarget.value))}
            onPointerUp={commitScrub}
            onPointerCancel={commitScrub}
            onKeyUp={commitScrub}
            style={{ flex: 1, minWidth: 90, accentColor: "#2563eb" }}
          />
          <span className="mono" style={timeTextStyle}>
            {fmtTime(durationS)}
          </span>
        </div>

        <div style={actionRow}>
          <button className="primary" onClick={onPlayAlong}>
            ▶ Play along
          </button>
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

// Opaque render cover: sits above the notation AND the chrome (so ✕ can't be tapped
// mid-render — Cancel is the deliberate escape), showing only the progress bar.
const coverStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  // Above the chrome buttons (roundBtn is 1002): at EQUAL z-index the later DOM node
  // wins, so ✕ / A-AA-AAA painted on top of the "cover" and stayed tappable — letting
  // the user kick off a second render on top of the running one.
  zIndex: 1003,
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

const transportRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  width: "100%",
  color: "#fff",
};
const playBtnStyle: CSSProperties = {
  minWidth: 44,
  fontSize: "1.05rem",
  lineHeight: 1,
};
const timeTextStyle: CSSProperties = {
  fontSize: "0.78rem",
  opacity: 0.85,
  minWidth: 38,
  textAlign: "center",
};
const actionRow: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  alignItems: "center",
  justifyContent: "center",
};

const barStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 1001,
  display: "flex",
  flexDirection: "column",
  gap: 10,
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
