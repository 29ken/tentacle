import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import {
  applyCursorStyle,
  applyPageMargins,
  CURSOR_OPTIONS,
  estimateParseMs,
  nextFrame,
  placeCursorAtBeat,
  recordParseMs,
  renderProgressively,
  type ProgressiveRender,
  type RenderProgress,
} from "../ui/osmdView.ts";
import { SmoothBar } from "../ui/SmoothBar.tsx";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { fetchListenTimeline } from "../live/listenParts.ts";
import { partLabels } from "./partLabels.ts";
import {
  makePerfClock,
  performanceBeats,
  resolveTempoMap,
  type PlayTimeline,
} from "../live/timeline.ts";
import { beatAtPoint } from "../ui/osmdGeom.ts";
import { impactMedium, selectionChanged } from "../ui/haptics.ts";
import { edgeDirection } from "./edgeTurn.ts";
import { PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { readPersistedXml, writePersistedXml } from "../omr/xmlStore.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { type AnalyzeTarget, type ScorePart } from "../api/client.ts";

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
 * (play along · listen · download) along the bottom. Pressing Listen plays
 * the melody with a moving bar and turns pages as it goes.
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

/** Slice of the progress bar owned by the MusicXML parse on a fresh open (the layout
 * owns the rest). Roughly what the two cost relative to each other on a big score. */
const PARSE_SHARE = 0.3;

// --- Grabbing the playback line ------------------------------------------------------
/** Grab anywhere NEAR the line, not just the few px of the line itself — a 3px cursor is
 * impossible to hit with a fingertip, and while it's playing it's a MOVING 3px target, so
 * the landing zone has to be generous enough to catch a line that's sliding under you. */
const GRAB_PX = 44;
/** Hold the line still this long to grab it. Below it, the gesture belongs to the page
 * scroller (a swipe), which is why dragging used to turn the page instead of the line.
 * Kept short so a moving line freezes (playback pauses) almost as soon as you press near
 * it, instead of drifting away during a long hold — a fast flick still moves past the slop
 * within this window and stays a swipe. */
const HOLD_MS = 140;
/** Move further than this before the hold lands and it was a swipe, not a grab. */
const HOLD_SLOP_PX = 10;
/** Drag into this band at the edge of the screen to arm the auto page turn. */
const EDGE_PX = 64;
/** …and linger there this long for each turn (it repeats while you stay). */
const EDGE_DWELL_MS = 550;
/** A smooth page turn is still animating for about this long, and the notation under the
 * finger is mid-flight — don't read a beat off it until it settles. */
const TURN_SETTLE_MS = 450;

// --- Handing the screen over to the sheet ---------------------------------------------
/** Let the finished bar be seen for a beat before the cover starts to leave — a bar that
 * vanishes at 90% reads as "it gave up", not "it's done". */
const COVER_HOLD_MS = 220;
/** …then the cover lifts off the notation over this long, instead of blinking out of
 * existence and dumping a wall of staves on the eye in one frame. */
const COVER_FADE_MS = 340;

/**
 * Reopened scores keep their LIVE ENGINE, not a picture of it.
 *
 * We used to cache the rendered SVG markup and paint it back on reopen. That was wrong
 * twice over: a detached SVG re-parented into a differently-measured container lays out
 * wrong (visibly misaligned), and — more fundamentally — a picture carries none of OSMD's
 * in-memory layout, so the playback cursor, page turns and seeking couldn't work without
 * re-parsing and re-rendering the whole score. Pressing Listen re-rendered.
 *
 * Instead we keep the loaded OpenSheetMusicDisplay ALIVE together with its own container
 * DOM node, detached on close and re-attached on reopen. Reopening is then instant AND
 * fully interactive — it IS the render, not a snapshot of one.
 *
 * Cost: each entry pins a parsed score plus its rendered SVG, so this is deliberately a
 * handful of pieces, not twenty. (It also can't survive the app being killed — OSMD's
 * model isn't serialisable — so a cold start pays one honest render.)
 */
interface LiveScore {
  osmd: OpenSheetMusicDisplay;
  /** OSMD's own container; we move this node in and out of the reader's host. */
  container: HTMLDivElement;
  /** The layout this is currently rendered at — a mismatch means re-render (no re-parse). */
  sizeIdx: number;
  horizontal: boolean;
  vw: number;
  vh: number;
}
const liveScores = new Map<string, LiveScore>();
// Deliberately small: a big score's parsed model + rendered SVG is heavy, and this is a
// phone. Two covers the case that matters (close a piece and reopen it, or flip between
// two) without holding a pile of scores in memory.
const MAX_LIVE_SCORES = 2;

function keepLive(url: string, entry: LiveScore): void {
  liveScores.delete(url);
  liveScores.set(url, entry); // re-insert so Map order tracks recency
  while (liveScores.size > MAX_LIVE_SCORES) {
    const oldest = liveScores.keys().next().value;
    if (oldest === undefined) break;
    liveScores.delete(oldest); // dropping the ref lets OSMD + its SVG be collected
  }
}


/**
 * Where to (re)start playback. The two gestures mean different things on a piece with
 * repeats: grabbing the line on the SCORE says "play from this bar" (a notation beat —
 * the first pass through it), while dragging the TRANSPORT says "jump to this moment"
 * (an elapsed second — which may be the second pass).
 */
type Seek = { kind: "beat" | "sec"; value: number };

/** How long the piece actually PLAYS, in seconds — repeats expanded and every section
 *  timed at its own tempo. (The written length would under-report a piece with repeats.) */
function performanceSeconds(tl: PlayTimeline, tempoMap?: [number, number][]): number {
  const map = resolveTempoMap(tl, tempoMap);
  return makePerfClock(tl, map)(performanceBeats(tl));
}

/** m:ss, the way a player expects to read a duration. */
function fmtTime(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

export function FullscreenScore({
  musicXmlUrl,
  listen,
  downloadUrl,
  onPlayAlong,
  onClose,
}: {
  musicXmlUrl: string;
  /** What the in-reader Listen button should play. */
  listen: { target: AnalyzeTarget; title: string; tempoMap?: [number, number][] };
  downloadUrl: string;
  /** Leave the reader for the live play-along screen. */
  onPlayAlong: () => void;
  onClose: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  // OSMD's own container div. We own this node (not React) so it can be moved in and out
  // of the host across opens, carrying the live engine's rendered DOM with it.
  const containerRef = useRef<HTMLDivElement | null>(null);
  const renderSeqRef = useRef(0); // only the newest renderAt may write the cache / go ready
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  // The MusicXML, kept so a cache-painted view can lazily load OSMD only if Listen is
  // used. `osmdReady` = OSMD is laid out for the current view (required for the cursor).
  const xmlRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const listenRef = useRef<ListenHandle>(null);
  const pendingListenRef = useRef(false);
  // Where to start once the on-demand render lands: a notation beat (the score line) or an
  // elapsed second on the performance clock (the transport scrubber).
  const pendingSeekRef = useRef<Seek>({ kind: "beat", value: 0 });
  const [osmdReady, setOsmdReady] = useState(false);
  // OSMD's OWN vertical-stack page offsets, captured right after each render (before
  // fitPages repositions them for horizontal). followBeat maps a cursor y — which OSMD
  // computes in that space — to a page. Assuming "page height == viewport height" was
  // wrong (page margins change it), which is why the auto page-turn never fired.
  const pageTopsRef = useRef<number[]>([]);
  const pagesRef = useRef(0); // page count, readable from the edge-turn timer (state is stale there)
  // Dragging the playback line. The line lives INSIDE the page scroller, so a plain
  // pointerdown-to-drag fought the scroller for the gesture and the page moved instead.
  // It's now a press-and-hold: hold the line still → it pops out (+ haptic) and only then
  // do we own the gesture; move first and it's an ordinary page swipe, untouched.
  const seekDragRef = useRef(false); // the line is GRABBED — we own the gesture
  const holdTimerRef = useRef(0); // press-and-hold in progress (not yet grabbed)
  const holdFromRef = useRef<{ x: number; y: number; id: number } | null>(null);
  // A touch drop still synthesizes a click, which would toggle the chrome every time you
  // let go of the line. Set on drop, cleared by the next press — so a missing click can't
  // leave it armed and swallow a later tap.
  const eatClickRef = useRef(false);
  const edgeTimerRef = useRef(0); // dwelling in an edge zone → auto page turn, repeating
  const edgeDirRef = useRef(0); // -1 = back, +1 = forward, 0 = not at an edge
  const turnUntilRef = useRef(0); // while a page-turn animates, the sheet under the finger lies
  // Playback transport (play/pause + scrubber + duration), driven through listenRef.
  const [timeline, setTimeline] = useState<PlayTimeline | null>(null);
  const [playing, setPlaying] = useState(false);
  // The score's instrument parts, and which of them to sound. Listening plays the WHOLE
  // score by default (empty = all) — the picker below narrows it to one instrument/hand.
  const [scoreParts, setScoreParts] = useState<ScorePart[]>([]);
  const [chosenParts, setChosenParts] = useState<number[]>([]);
  // "Piano, Piano" tells you nothing about which hand — number the repeats.
  const partNames = partLabels(scoreParts);
  // Elapsed seconds on the PERFORMANCE clock, straight off the audio clock (ListenButton's
  // onTime). Deliberately NOT derived from the sounding note: that position is where you are
  // in the SCORE, so it only moves at note onsets and it jumps back on a repeat — as the
  // cursor should, and the clock should not.
  const [playSec, setPlaySec] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null); // seconds; non-null while dragging
  const scrubbingRef = useRef(false); // finger is down on the scrubber
  // The score cursor's beat. A ref, not state: nothing RENDERS from it (the cursor is placed
  // imperatively on the OSMD canvas), so keeping it in state re-rendered the whole overlay on
  // every note onset for nothing. The transport reads the clock (playSec), not this.
  const beatRef = useRef(0); // latest position, readable from non-reactive code (renderAt)
  // In-flight progressive render, so leaving mid-render can abort it — otherwise the
  // background whole-score pass keeps seizing the thread after unmount and the app
  // freezes while the user is trying to navigate away.
  const progRef = useRef<ProgressiveRender | null>(null);
  // Last page the Listen auto-flip scrolled to, so we animate a page turn only when
  // the beat actually crosses onto a new page — not once per note on the same page
  // (which would restart the smooth-scroll every note and stutter). -1 = stopped.
  const lastFollowPageRef = useRef(-1);
  const [loading, setLoading] = useState(true);
  // The cover outlives `loading`: when the render lands it holds a beat (so the bar is seen
  // reaching the end rather than being yanked away mid-fill), then lifts off the sheet.
  const [covered, setCovered] = useState(true);
  // Progress behind the cover, which stays up until the score is fully drawn — the user
  // watches a bar, not the notation flickering in. Both costs it reports (the MusicXML
  // parse and the whole-score layout pass) are single blocking calls that can't report
  // from the inside, so each update also carries a predicted target + duration for
  // SmoothBar to animate across them; otherwise the bar just freezes mid-render.
  const [progress, setProgress] = useState<RenderProgress>({ value: 0 });
  const [preparing, setPreparing] = useState(true); // parsing (no notation yet)
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [chrome, setChrome] = useState(true);
  // Seed from the saved default so the size the player last picked opens by default.
  const [scaleIdx, setScaleIdx] = useState(() => useSheetPrefs.getState().sizeIdx);
  // Page-turn axis preference (changing it in Settings applies on next open).
  // Horizontal = swipe ←→; vertical = OSMD's native ↕ stacking.
  // ⚠️ Horizontal lays OSMD's vertical pages sideways + remaps the cursor — needs
  //    on-device tuning (scroll-snap on absolute pages, cursor left/top remap).
  const [prefHorizontal] = useState(() => useSheetPrefs.getState().direction === "horizontal");
  // Turning the phone sideways re-lays the score out for the new shape. Landscape also
  // pages sideways: a wide, short screen turns like a book, whatever the axis preference.
  const [landscape, setLandscape] = useState(
    () => window.matchMedia?.("(orientation: landscape)").matches ?? false,
  );
  const horizontal = landscape || prefHorizontal;
  /** Pages on screen at once — a landscape spread shows two, like an open book. */
  const perScreen = landscape ? 2 : 1;

  useEffect(() => {
    const mq = window.matchMedia?.("(orientation: landscape)");
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setLandscape(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  /** Width one page gets: the whole screen, or half of it in a two-page spread. */
  const pageWidth = () => {
    const host = hostRef.current;
    return (host?.clientWidth || window.innerWidth || 1) / perScreen;
  };

  // Page format + zoom for a note-size preset: a page takes the *visible* area's
  // aspect ratio (the host, already inset by the safe-area padding below), and
  // zoom maps that page to exactly that many pixels — so nothing is clipped by
  // the notch/status bar at the top or the home indicator at the bottom.
  //
  // In a spread each page only gets HALF the width, so it's laid out against that half —
  // which is what makes the two pages page-shaped instead of squashed letterboxes.
  const layoutFor = (units: number) => {
    const vw = pageWidth();
    const vh = hostRef.current?.clientHeight || window.innerHeight || 1;
    return {
      pageFormat: `${units}x${Math.round(units * (vh / vw))}`,
      zoom: vw / (units * UNIT_PX),
    };
  };

  /**
   * OSMD scales the page it draws to fill its CONTAINER's width — it treats the container as
   * the paper, and `pageFormat`/`zoom` only as the shape and scale to fit into it. So asking
   * for a half-width page inside a full-width container got us a page stretched back up to
   * full width, twice as tall as it should be, with the music spilling onto the page below.
   * That was the whole "OSMD won't lay out a short page" mystery.
   *
   * The fix is to hand it a container the width of ONE page while it renders. Afterwards the
   * container is opened back up to the full screen so the pages can be laid side by side —
   * the drawn SVGs keep the size they were given, so widening it costs nothing.
   */
  const setRenderWidth = (spread: boolean) => {
    const container = containerRef.current;
    if (container) container.style.width = spread ? `${100 / perScreen}%` : "100%";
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
        // In book mode each page takes half the screen and only the LEFT page of a spread
        // is a snap point, so a swipe turns the leaf (two pages) rather than sliding the
        // right-hand page over to the left.
        const width = 100 / perScreen;
        const leftPage = i % perScreen === 0;
        Object.assign(w.style, {
          position: "absolute",
          top: "0",
          left: `${i * width}%`,
          width: `${width}%`,
          height: "100%",
          display: "flex",
          // Top-align (not center): if OSMD draws a page marginally taller than the
          // viewport, centering clips the TOP of the staff — top-align keeps it visible.
          alignItems: "flex-start",
          justifyContent: "center",
          scrollSnapAlign: leftPage ? "start" : "none",
          scrollSnapStop: leftPage ? "always" : "normal",
          margin: "0",
        });
      } else {
        Object.assign(w.style, { scrollSnapAlign: "start", scrollSnapStop: "always", margin: "0 auto" });
      }
    });
    pagesRef.current = wraps.length; // the edge-turn timer needs this without a re-render
    setPages(wraps.length);
  };

  /** Is the kept-alive engine already laid out for exactly this screen + size + axis? */
  const liveMatches = (live: LiveScore, idx: number) => {
    const host = hostRef.current;
    return (
      !!host &&
      live.sizeIdx === idx &&
      live.horizontal === horizontal &&
      live.vw === host.clientWidth &&
      live.vh === host.clientHeight
    );
  };

  /** Remember the LIVE engine under the layout it is currently rendered at. */
  const stashLive = (idx: number) => {
    const osmd = osmdRef.current;
    const container = containerRef.current;
    const host = hostRef.current;
    if (!osmd || !container || !host) return;
    keepLive(musicXmlUrl, {
      osmd,
      container,
      sizeIdx: idx,
      horizontal,
      vw: host.clientWidth,
      vh: host.clientHeight,
    });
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
    const xml = xmlRef.current;
    // The parse only happens on a FRESH open; a note-size change re-lays-out the engine
    // that's already loaded. So it only owns a slice of the bar when it's actually run.
    const needsParse = !loadedRef.current;
    const base = needsParse ? PARSE_SHARE : 0;
    setPreparing(needsParse);
    setProgress({ value: 0, next: base, etaMs: needsParse ? estimateParseMs(xml) : 0 });
    setLoading(true);
    setCovered(true); // hide the layout being rebuilt (a note-size change re-covers too)
    try {
      if (needsParse) {
        // Let the cover + bar actually PAINT before we seize the thread: osmd.load is
        // synchronous under its promise, so without this yield the parse runs before the
        // browser ever draws the cover, and the bar starts life already frozen.
        await nextFrame();
        if (!mountedRef.current || seq !== renderSeqRef.current) return;
        const t0 = performance.now();
        await osmd.load(xml); // the big synchronous parse — behind the cover
        recordParseMs(xml, performance.now() - t0); // calibrate the next score's estimate
        if (!mountedRef.current || seq !== renderSeqRef.current) return;
        loadedRef.current = true;
        setPreparing(false);
        setProgress({ value: base });
      }
      // Narrow the container to ONE page for the duration of the render — OSMD sizes the page
      // it draws to the container, so this is what makes a spread's pages come out half-width
      // instead of stretched back to full width (see setRenderWidth).
      setRenderWidth(true);
      const { pageFormat, zoom } = layoutFor(SCALES[idx].units);
      osmd.setOptions({ pageFormat });
      // BOTH must come AFTER setOptions, which quietly resets them to OSMD's defaults:
      // the `compact` preset zeroes the page margins (clipping the top staff line), and an
      // absent `cursorsOptions` restores the green highlight-box cursor. Setting either at
      // construction is pointless — every render undoes it first.
      applyPageMargins(osmd);
      applyCursorStyle(osmd);
      osmd.zoom = zoom;
      const prog = renderProgressively(osmd, {
        onChunk: fitPages,
        viewportEl: host,
        // The layout drives the rest of the bar, above whatever slice the parse took.
        onProgress: (p) => {
          if (!mountedRef.current || seq !== renderSeqRef.current) return;
          const span = 1 - base;
          setProgress({
            value: base + p.value * span,
            next: p.next == null ? undefined : base + p.next * span,
            etaMs: p.etaMs,
          });
        },
      });
      progRef.current = prog;
      await prog.complete;
      if (!mountedRef.current || seq !== renderSeqRef.current) return; // a newer render won
      // Drawing is done and the SVGs keep the size they were drawn at, so open the container
      // back up to the full screen — fitPages then lays the pages out across it, side by side.
      setRenderWidth(false);
      fitPages();
      stashLive(idx); // keep the ENGINE alive so reopening is instant AND still interactive
      host.scrollTop = 0;
      host.scrollLeft = 0;
      setPage(1);
      // Park the playback line at the current position (start of the piece on a fresh
      // open) so it's ALWAYS on screen — it's both your place-marker and the handle you
      // drag to seek. Nothing to grab if it only appears while sounding.
      placeCursorAtBeat(osmd, beatRef.current, false);
      setOsmdReady(true);
      setLoading(false);
    } catch (e) {
      setRenderWidth(false); // never leave the container stuck at one page wide
      if (mountedRef.current && seq === renderSeqRef.current) {
        // Don't leave a queued play armed — a LATER successful render would otherwise
        // flip osmdReady and start playback out of nowhere.
        pendingListenRef.current = false;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      }
    }
  };

  // A new note size always re-lays-out — but never re-PARSES (the engine is already
  // loaded). Playback stops because the cursor's page geometry moves under it.
  const applyScale = (idx: number) => {
    listenRef.current?.stop();
    void renderAt(idx);
  };

  // A reopened score brings its laid-out engine back, so this is normally a no-op. Kept
  // because the transport calls it before starting playback.
  const ensureRendered = async (): Promise<void> => {
    if (osmdReady) return;
    await renderAt(scaleIdx);
  };

  // Rotating changes the page aspect, the zoom AND the number of pages on screen, so the
  // score has to be laid out again — the same work a note-size change does. Skipped on the
  // first pass: the open path below is already rendering at the current orientation.
  const laidOutRef = useRef(false);
  useEffect(() => {
    if (!laidOutRef.current) {
      laidOutRef.current = true;
      return;
    }
    if (!loadedRef.current) return; // still parsing — the open path will use the new layout
    listenRef.current?.stop(); // the cursor's page geometry moves under a re-layout
    void renderAt(scaleIdx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landscape]);

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return; // no cleanup registered on this path — set mountedRef AFTER it
    mountedRef.current = true;
    setError(null);
    const initIdx = useSheetPrefs.getState().sizeIdx;

    // --- Reopen: bring the LIVE engine back ------------------------------------------
    const live = liveScores.get(musicXmlUrl);
    if (live) {
      osmdRef.current = live.osmd;
      containerRef.current = live.container;
      loadedRef.current = true; // already parsed — never pay that again for this piece
      host.replaceChildren(live.container);
      if (liveMatches(live, initIdx)) {
        // Same screen, same note size, same axis: this IS the render we left behind, with
        // its layout, cursor and geometry intact. Nothing to do — it's immediately usable.
        keepLive(musicXmlUrl, live); // touch it: most-recently-used
        setScaleIdx(initIdx);
        fitPages();
        setOsmdReady(true);
        setLoading(false);
        setCovered(false); // nothing was rendered — don't fade a cover in front of a sheet
        //                    that's already there; this path must stay instant.
      } else {
        // Rotated, or a different note size: re-lay-out only. No re-parse.
        setOsmdReady(false);
        void renderAt(initIdx);
      }
      return () => {
        cancelled = true;
        mountedRef.current = false;
        progRef.current?.cancel();
        progRef.current = null;
        live.container.remove(); // detach, but KEEP the engine for the next open
      };
    }

    // --- First open of this piece: build the engine on its own container --------------
    setLoading(true);
    setOsmdReady(false);
    loadedRef.current = false;
    const container = document.createElement("div");
    container.style.width = "100%";
    host.replaceChildren(container);
    containerRef.current = container;

    const osmd = new OpenSheetMusicDisplay(container, {
      autoResize: false,
      backend: "svg",
      drawingParameters: "compact",
      drawTitle: false,
      pageFormat: layoutFor(SCALES[initIdx].units).pageFormat,
      cursorsOptions: CURSOR_OPTIONS, // …and re-asserted before every render; see applyCursorStyle
    });
    applyPageMargins(osmd); // re-applied in renderAt too — setOptions resets these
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
        await renderAt(initIdx); // parse + layout, once, behind the cover + progress bar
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
      // Detach the container but DON'T destroy the engine — `liveScores` holds it (stashed
      // once the render lands), so the next open re-attaches this exact laid-out score.
      container.remove();
    };
  }, [musicXmlUrl]);

  // If the user hit play while a cached image was showing, start once the on-demand
  // render has laid OSMD out (so the line has a score to sit on).
  useEffect(() => {
    if (!osmdReady || !pendingListenRef.current) return;
    pendingListenRef.current = false;
    const from = pendingSeekRef.current;
    pendingSeekRef.current = { kind: "beat", value: 0 };
    const id = window.setTimeout(() => seekNow(from), 0);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  // Merge every part (or just the chosen ones), exactly as ListenButton will when it plays —
  // otherwise the transport would show the length of the graded part alone while the reader
  // sounds the whole score.
  const chosenKey = chosenParts.length ? [...chosenParts].sort((a, b) => a - b).join(",") : "all";
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const got = await fetchListenTimeline(listen.target, listen.title, chosenParts);
        if (!alive) return;
        setTimeline(got.timeline);
        setScoreParts(got.parts);
      } catch {
        /* no timeline → the transport just can't show a duration */
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pieceKey, chosenKey]);

  // The transport runs on the PERFORMANCE clock (repeats expanded), not the written score:
  // a piece that repeats plays longer than it is written, and its elapsed time keeps climbing
  // through the repeat while the cursor jumps back to the repeated bar.
  // The right-hand page of the spread you're on (== `page` when only one page is showing,
  // and clamped at the end of the piece — the last leaf can be a single page).
  const spreadEnd = Math.min(page + perScreen - 1, pages);

  const durationS = timeline ? performanceSeconds(timeline, listen.tempoMap) : 0;
  const currentS = Math.min(scrub ?? playSec, durationS || Infinity);

  const seekNow = (s: Seek) => {
    const v = Math.max(0, s.value);
    if (s.kind === "sec") listenRef.current?.playFromSeconds(v);
    else listenRef.current?.playFrom(v);
  };

  /** Start (or restart) playback. Renders OSMD first if we're showing a cached image, so
   *  the playback line has a laid-out score to move over. */
  const startFrom = async (s: Seek): Promise<void> => {
    if (!osmdReady) {
      pendingSeekRef.current = s;
      pendingListenRef.current = true;
      await ensureRendered();
      return; // the effect above starts playback once OSMD is ready
    }
    seekNow(s);
  };

  const togglePlay = () => {
    if (playing) {
      listenRef.current?.stop();
      return;
    }
    // Parked at the end → replay from the top; otherwise resume where the clock stopped.
    // Both are performance-clock seconds, so resuming inside a repeat resumes in the pass
    // you were actually hearing (a notation beat could only ever restart the first pass).
    const atEnd = durationS > 0 && playSec >= durationS - 0.05;
    void startFrom({ kind: "sec", value: atEnd ? 0 : playSec });
  };

  const commitScrub = () => {
    if (!scrubbingRef.current && scrub == null) return;
    scrubbingRef.current = false;
    const b = scrub;
    // Adopt the dropped position BEFORE clearing `scrub`, or the thumb snaps back to the
    // old time while startFrom() (which may need a render first) gets going.
    if (b != null) setPlaySec(b);
    setScrub(null);
    if (b != null) void startFrom({ kind: "sec", value: b });
  };

  const cursorEl = (): HTMLElement | undefined =>
    (osmdRef.current as unknown as { cursor?: { cursorElement?: HTMLElement } })?.cursor
      ?.cursorElement;

  /** The grabbed line pops out — thicker and a touch taller — so it's obvious the hold
   * landed and the finger now owns the line rather than the page.
   *
   * Scale ONLY. A `drop-shadow` here painted a blue glow OUTSIDE the img's box, and WebKit
   * invalidates the box, not the spill — so dragging the line smeared a trail of glowing
   * bars down the score that never washed out. `will-change` puts it on its own layer for
   * the drag, so moving it can't dirty the notation underneath either. */
  const showGrabbed = (on: boolean) => {
    const el = cursorEl();
    if (!el) return;
    el.style.transition = "transform 120ms ease-out";
    el.style.transformOrigin = "center center";
    el.style.transform = on ? "scaleX(3) scaleY(1.05)" : "";
    el.style.willChange = on ? "transform" : "";
  };

  /** Which page is actually under the viewport right now. Read from the scroller, not from
   * `page` state, because the edge-turn timer's closure would hold a stale one. */
  const pageIdxNow = (host: HTMLDivElement): number => {
    // Horizontal scrolls by SPREAD, so a screenful is `perScreen` pages; this reports the
    // left-hand page of the spread you're looking at.
    if (horizontal) {
      return Math.round(host.scrollLeft / (host.clientWidth || 1)) * perScreen;
    }
    const tops = pageTopsRef.current;
    if (!tops.length) return Math.round(host.scrollTop / (host.clientHeight || 1));
    return tops.reduce(
      (best, t, i) =>
        Math.abs(t - host.scrollTop) < Math.abs(tops[best] - host.scrollTop) ? i : best,
      0,
    );
  };

  const stopEdgeTurn = () => {
    window.clearInterval(edgeTimerRef.current);
    edgeTimerRef.current = 0;
    edgeDirRef.current = 0;
  };

  const cancelHold = () => {
    window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = 0;
    holdFromRef.current = null;
  };

  /** Turn one page while the line is being dragged — the reader follows the finger to the
   * edge and keeps going, so you can drag the line onto a page that isn't on screen yet. */
  const turnPage = (dir: number) => {
    const host = hostRef.current;
    if (!host) return;
    const idx = pageIdxNow(host);
    // One "turn" is one screenful — a whole leaf in book mode, not half a spread.
    const next = Math.min(
      Math.max(idx + dir * perScreen, 0),
      Math.max(0, pagesRef.current - 1),
    );
    if (next === idx) return; // already at the first/last page
    turnUntilRef.current = performance.now() + TURN_SETTLE_MS;
    if (horizontal) {
      const spread = Math.floor(next / perScreen);
      host.scrollTo({ left: spread * (host.clientWidth || 1), behavior: "smooth" });
    } else host.scrollTo({ top: pageTopsRef.current[next] ?? 0, behavior: "smooth" });
    selectionChanged(); // a tick per page, so turns are felt without looking
  };

  /** Press and HOLD the line to grab it; a plain drag stays a page swipe. */
  const onPointerDown = (e: React.PointerEvent) => {
    eatClickRef.current = false;
    const el = cursorEl();
    if (!osmdReady || !el) return;
    const r = el.getBoundingClientRect();
    const near =
      e.clientX >= r.left - GRAB_PX &&
      e.clientX <= r.right + GRAB_PX &&
      e.clientY >= r.top - GRAB_PX &&
      e.clientY <= r.bottom + GRAB_PX;
    if (!near) return; // let it fall through to the chrome toggle / page swipe
    const host = e.currentTarget;
    const grab = () => {
      holdTimerRef.current = 0;
      holdFromRef.current = null;
      seekDragRef.current = true;
      host.setPointerCapture?.(e.pointerId);
      impactMedium(); // the hold landed — you have the line
      showGrabbed(true);
      // Picking the line up while it's playing pauses: the music would otherwise carry on
      // dragging the line out from under the finger. Dropping it plays from where it lands.
      listenRef.current?.stop();
    };
    // A mouse can't fight a touch-scroller for the gesture, so it grabs on press.
    if (e.pointerType === "mouse") return grab();
    holdFromRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    holdTimerRef.current = window.setTimeout(grab, HOLD_MS);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;

    // Still deciding: moving this early means they meant to swipe the page, not grab.
    const from = holdFromRef.current;
    if (from && !seekDragRef.current) {
      if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > HOLD_SLOP_PX) cancelHold();
      return;
    }
    if (!seekDragRef.current) return;

    // Hold near an edge and the pages keep turning under the line (repeating, so you can
    // carry it several pages). Re-arm only when the zone CHANGES, or the dwell restarts
    // on every frame and it never fires.
    const dir = edgeDirection(
      e.clientX,
      e.clientY,
      host.getBoundingClientRect(),
      horizontal,
      EDGE_PX,
    );
    if (dir !== edgeDirRef.current) {
      stopEdgeTurn();
      edgeDirRef.current = dir;
      if (dir !== 0) edgeTimerRef.current = window.setInterval(() => turnPage(dir), EDGE_DWELL_MS);
    }

    // Mid-turn the notation is sliding past the finger, so the note "under" it is whatever
    // happens to be flying by — leave the line where it is until the page settles.
    if (performance.now() < turnUntilRef.current) return;
    const b = beatAtPoint(osmd, host, e.clientX, e.clientY, pageIdxNow(host));
    if (b != null) {
      beatRef.current = b;
      placeCursorAtBeat(osmd, b, false);
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    cancelHold();
    stopEdgeTurn();
    if (!seekDragRef.current) return;
    seekDragRef.current = false;
    showGrabbed(false);
    eatClickRef.current = true; // the drop is not a tap — don't toggle the chrome
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;
    const b = beatAtPoint(osmd, host, e.clientX, e.clientY, pageIdxNow(host));
    // Dropped on the SCORE — "play from this bar" (a notation beat), not a moment in time.
    void startFrom({ kind: "beat", value: b ?? beatRef.current }); // play from where it was dropped
  };

  const onPointerCancel = () => {
    cancelHold();
    stopEdgeTurn();
    if (!seekDragRef.current) return;
    seekDragRef.current = false;
    showGrabbed(false);
  };

  // While the line is grabbed the page must NOT scroll under it. touch-action can't do
  // this — WebKit decides scrollability when the touch starts, long before the hold has
  // landed — so we veto the scroll per-move instead. It has to be a native, NON-passive
  // listener: React attaches its own touchmove passively, where preventDefault is a no-op.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const veto = (e: TouchEvent) => {
      if (seekDragRef.current) e.preventDefault();
    };
    host.addEventListener("touchmove", veto, { passive: false });
    return () => {
      host.removeEventListener("touchmove", veto);
      window.clearTimeout(holdTimerRef.current);
      window.clearInterval(edgeTimerRef.current);
    };
  }, []);

  // Hand the screen over to the sheet: hold on the full bar, fade the cover off, THEN drop
  // it. (Unmounting on `loading` alone is the hard cut — the sheet just appears.) Raising
  // the cover is the renders' job, not this effect's: a reopen off the live cache lowers it
  // during the very first commit, and re-raising it here would fade a cover in front of a
  // sheet that was already on screen.
  useEffect(() => {
    if (loading || !covered) return;
    const t = window.setTimeout(() => setCovered(false), COVER_HOLD_MS + COVER_FADE_MS);
    return () => window.clearTimeout(t);
  }, [loading, covered]);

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
      // Playback stopped/paused. LEAVE THE LINE WHERE IT IS — it marks your place, and
      // it's the handle you grab to scrub. (It used to be hidden here, so on pause the
      // position was lost and there was nothing left to drag.)
      lastFollowPageRef.current = -1; // a restart re-scrolls to the cursor's page
      return;
    }
    // While the user is dragging the scrubber, don't let playback write the position —
    // it would fight the finger and snap the thumb back to the sounding note.
    if (!scrubbingRef.current) {
      beatRef.current = b;
    }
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
      // The page the cursor moved to may be the RIGHT half of the spread already on screen —
      // scroll to the spread that contains it, so playback doesn't jog the view sideways
      // every time the line crosses a leaf's centre fold.
      const spread = Math.floor(pageIdx / perScreen);
      host.scrollTo({ left: spread * (host.clientWidth || 1), behavior: "smooth" });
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
    // Horizontal counts SPREADS, so scale back up to pages — the counter names the
    // left-hand page of the spread you're on.
    const p = horizontal
      ? Math.round(pos / span) * perScreen + 1
      : Math.round(pos / span) + 1;
    setPage((cur) => (cur === p ? cur : p));
  };

  const hidden = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  return createPortal(
    // Tapping anywhere (that isn't a swipe, a control, or the bar) toggles chrome.
    <div
      style={overlayStyle}
      onClick={() => {
        if (eatClickRef.current) {
          eatClickRef.current = false;
          return; // that "tap" was letting go of the line
        }
        setChrome((c) => !c);
      }}
    >
      <div
        ref={hostRef}
        style={horizontal ? pagesStyleH : pagesStyle}
        onScroll={onScroll}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      />
      {covered && !error && (
        // Opaque cover over the render + a progress bar, so the user watches a clean
        // "Rendering…" instead of the notation flickering in. Cancel is the escape
        // hatch (aborts the render on unmount).
        <div
          style={loading ? coverStyle : coverLeavingStyle}
          onClick={(e) => e.stopPropagation()}
        >
          <span className="spinner" />
          {/* No numeric %: the passes that dominate the wait block the main thread, so a
              React-rendered number physically cannot tick during them — it would sit at a
              stale "18%" beside a bar that's visibly moving. The bar IS the readout. */}
          <div style={{ fontWeight: 700, fontSize: "1.05rem" }}>
            {preparing ? "Preparing…" : "Rendering…"}
          </div>
          <SmoothBar {...progress} />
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
          {/* A spread shows two pages at once, so name both — "1 / 6" while you are looking
              at pages 1 AND 2 reads like the reader has lost its place. */}
          {spreadEnd > page ? `${page}–${spreadEnd}` : page} / {pages}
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
            parts={chosenParts}
            onParts={setScoreParts}
            onBeat={followBeat}
            // The score cursor follows the NOTES (onBeat — it jumps back on a repeat);
            // the transport follows the CLOCK (onTime — it never does).
            onTime={(sec) => {
              if (!scrubbingRef.current) setPlaySec(sec);
            }}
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
            {playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <span className="mono" style={timeTextStyle}>
            {fmtTime(currentS)}
          </span>
          <input
            type="range"
            min={0}
            // Seconds, matching the m:ss labels either side — and the performance clock, so
            // the thumb crosses the bar once even when the music repeats a section.
            max={Math.max(durationS, 0.01)}
            step={0.01}
            value={currentS}
            // Enabled as soon as we know how long the piece is — from EITHER our own
            // fetch or ListenButton's (onTimeline). It used to hang off our fetch alone,
            // so the bar sat disabled (undraggable) while Listen happily played.
            disabled={durationS <= 0}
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

        {/* Which instruments to hear. A grand staff arrives as two parts (right hand, left
            hand) and a duet as soloist + accompaniment; by default we sound them ALL. Tap a
            part to isolate it — tapping the last one off falls back to "all", so the reader
            can never be left silently playing nothing. */}
        {scoreParts.length > 1 && (
          <div style={partsRow}>
            <button
              className={chosenParts.length === 0 ? "tonal" : "text-btn"}
              style={partChipStyle}
              aria-pressed={chosenParts.length === 0}
              onClick={() => setChosenParts([])}
            >
              All parts
            </button>
            {scoreParts.map((p, i) => {
              const on = chosenParts.includes(p.index);
              return (
                <button
                  key={p.index}
                  className={on ? "tonal" : "text-btn"}
                  style={partChipStyle}
                  aria-pressed={on}
                  onClick={() =>
                    setChosenParts((prev) =>
                      prev.includes(p.index)
                        ? prev.filter((i) => i !== p.index)
                        : [...prev, p.index],
                    )
                  }
                >
                  {partNames[i]}
                </button>
              );
            })}
          </div>
        )}

        <div style={actionRow}>
          <button className="primary" style={actionItemStyle} onClick={onPlayAlong}>
            <PlayIcon /> Play along
          </button>
          <a
            className="text-btn"
            style={downloadStyle}
            href={downloadUrl}
            target="_blank"
            rel="noreferrer"
            download
          >
            Download
          </a>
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

// Holding a finger still on the sheet must grab the playback line — NOT raise iOS's
// text-selection magnifier / callout over the notation, which steals the gesture.
const noLongPressUI: CSSProperties = {
  userSelect: "none",
  WebkitUserSelect: "none",
  WebkitTouchCallout: "none",
};

const pagesStyle: CSSProperties = {
  position: "relative",
  width: "100%",
  height: "100%",
  overflowX: "hidden",
  overflowY: "auto",
  scrollSnapType: "y mandatory",
  WebkitOverflowScrolling: "touch",
  ...noLongPressUI,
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
  ...noLongPressUI,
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
  opacity: 1,
  // Only transform/opacity — both compositor-side, so the reveal stays smooth even if the
  // main thread is still busy settling the freshly-rendered sheet.
  transition: `opacity ${COVER_FADE_MS}ms ease-out ${COVER_HOLD_MS}ms, transform ${COVER_FADE_MS}ms ease-out ${COVER_HOLD_MS}ms`,
};

/** The render landed: the cover lifts away — fading out while easing up a touch — and the
 * sheet is revealed under it, rather than replacing it between one frame and the next. */
const coverLeavingStyle: CSSProperties = {
  ...coverStyle,
  opacity: 0,
  transform: "scale(1.04)",
  pointerEvents: "none", // the sheet is live the moment the fade starts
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
// Part chips: one line, scrolled sideways rather than wrapped — an orchestral score has
// far too many parts to stack, and the bar must not grow taller than the music.
const partsRow: CSSProperties = {
  display: "flex",
  gap: 6,
  alignItems: "center",
  overflowX: "auto",
  WebkitOverflowScrolling: "touch",
  paddingBottom: 2,
};
const partChipStyle: CSSProperties = {
  flex: "0 0 auto",
  fontSize: "0.78rem",
  padding: "4px 10px",
  whiteSpace: "nowrap",
};
// The two actions split the row evenly and share the primary button's height,
// so the pill and the text link read as one aligned pair.
const actionRow: CSSProperties = {
  display: "flex",
  gap: 8,
  alignItems: "stretch",
  justifyContent: "center",
  width: "100%",
  maxWidth: 420,
};
const actionItemStyle: CSSProperties = { flex: 1 };
const downloadStyle: CSSProperties = {
  ...actionItemStyle,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 44,
  color: "#fff",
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
