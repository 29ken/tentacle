import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import type { NoteResult } from "../api/client.ts";
import {
  type Arrow,
  colorNotes,
  computeArrows,
  DRAGGING_COLOR,
  fetchXml,
  PITCH_COLOR,
  RUSHED_COLOR,
} from "./annotate.ts";
import {
  defaultZoom,
  hideCursor,
  placeCursorAtBeat,
  renderProgressively,
  useOsmdResize,
  type ProgressiveRender,
} from "../ui/osmdView.ts";
import { ShareIcon } from "../ui/icons.tsx";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";
import { annotatedScoreToPng } from "./exportScore.ts";

/**
 * The graded report drawn ON the sheet music instead of as a flat list: each
 * notehead is coloured for intonation, each off note gets a ↑/↓ sharp/flat arrow,
 * and each stem is coloured for timing — so the player sees WHEN each mistake
 * happened, and which way it was off, not a scroll of note rows.
 *
 * This component owns only the OSMD lifecycle (load → colour → render → place
 * arrows), zoom, and resize handling. The painting logic lives in ./annotate.ts.
 */

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 1.5;
const ZOOM_STEP = 0.15;
// Phones start further out — the desktop default oversizes the engraving there.
const DEFAULT_ZOOM = defaultZoom(0.6, 0.45);
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

interface AnnotatedScoreProps {
  /** Absolute URL of the MusicXML to render (library / built-in pieces). */
  musicXmlUrl?: string;
  /** Raw MusicXML to render directly (an uploaded piece). Takes precedence. */
  musicXml?: string;
  /** The graded per-note results to paint onto the notation. */
  notes: NoteResult[];
  /**
   * Playback position (quarter-note beats from the top of the score) to mark with
   * OSMD's cursor line while a take plays back — so the player sees WHERE on the
   * sheet the audio is. null/undefined hides the line.
   */
  cursorBeat?: number | null;
  /** Base name for the exported PNG (e.g. the piece title). */
  exportName?: string;
}

export function AnnotatedScore({
  musicXmlUrl,
  musicXml,
  notes,
  cursorBeat,
  exportName,
}: AnnotatedScoreProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  // Latest results, so a zoom/resize re-render (no notes in scope) can re-place arrows.
  const notesRef = useRef<NoteResult[]>(notes);
  notesRef.current = notes;
  const loadedRef = useRef(false);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [arrows, setArrows] = useState<Arrow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const zoomRef = useRef(zoom);
  // Host width the sheet was last laid out for — lets the resize handler skip
  // re-renders when the width is back unchanged (rotate → rotate back).
  const renderedWidthRef = useRef(-1);
  // In-flight progressive (chunked) render of the initial load, so a zoom/resize
  // render or an unmount can supersede it instead of racing it.
  const progressiveRef = useRef<ProgressiveRender | null>(null);

  const refreshArrows = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;
    try {
      setArrows(computeArrows(osmd, notesRef.current, host));
    } catch {
      setArrows([]);
    }
  }, []);

  /** The single synchronous OSMD render path (zoom, resize): layout at the current
   * zoom, then re-place arrows. Supersedes any in-flight progressive load render
   * so the two don't fight over the canvas. */
  const renderSheet = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host || !loadedRef.current) return;
    progressiveRef.current?.cancel();
    progressiveRef.current = null;
    try {
      osmd.zoom = zoomRef.current;
      osmd.render();
    } catch {
      return; // a render during teardown is harmless
    }
    renderedWidthRef.current = host.clientWidth;
    refreshArrows();
  }, [refreshArrows]);

  const changeZoom = useCallback(
    (next: number) => {
      const z = clampZoom(next);
      setZoom(z);
      zoomRef.current = z;
      renderSheet();
    },
    [renderSheet],
  );

  const [exporting, setExporting] = useState(false);
  // Flatten OSMD's coloured engraving + the ↑/↓ arrow overlays into one PNG and
  // hand it to the OS share sheet (Files / AirDrop / Messages) — or download it
  // on the web. Exports the whole sheet, not just the on-screen window.
  const exportSheet = useCallback(async () => {
    const host = hostRef.current;
    if (!host || loading) return;
    const wrap = (host.offsetParent as HTMLElement | null) ?? host.parentElement;
    if (!wrap) return;
    setExporting(true);
    try {
      const blob = await annotatedScoreToPng(host, wrap, arrows);
      const name = `${fileStem(exportName, "annotated-score")}.png`;
      await shareOrSaveFile(new File([blob], name, { type: "image/png" }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  }, [arrows, exportName, loading]);

  // Load → colour → render → place arrows, whenever the source or the results change.
  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    setLoading(true);
    setError(null);
    setArrows([]);
    loadedRef.current = false;

    const osmd =
      osmdRef.current ??
      new OpenSheetMusicDisplay(host, {
        // autoResize off: useOsmdResize below re-lays-out once per real width
        // change, instead of a full render per resize event (and one more right
        // after load) — the main cost behind slow loads and rotation freezes.
        autoResize: false,
        backend: "svg",
        drawingParameters: "compact",
        drawTitle: false,
        coloringEnabled: true,
      });
    osmdRef.current = osmd;

    (async () => {
      try {
        const xml = musicXml ?? (musicXmlUrl ? await fetchXml(musicXmlUrl) : "");
        if (!xml) throw new Error("no MusicXML source provided");
        if (cancelled) return;
        await osmd.load(xml);
        if (cancelled) return;
        colorNotes(osmd, notes); // must precede render — OSMD reads source colours then
        loadedRef.current = true;
        // Apply the current zoom BEFORE the first render. OSMD defaults to zoom 1.0,
        // and its line width in engraving units is containerPx / zoom / 10 — at 1.0 on
        // a phone that's a ~40-unit line, far too narrow, so measures overflow and
        // noteheads clump. Setting the real zoom here (what renderSheet does for
        // zoom/resize) makes the initial render lay out correctly instead of only
        // snapping into place on the first manual zoom.
        osmd.zoom = zoomRef.current;
        // Draw in widening measure windows, yielding between them, so a score with
        // thousands of notes doesn't freeze taps/scrolling during its initial draw.
        const prog = renderProgressively(osmd);
        progressiveRef.current = prog;
        await prog.done;
        if (cancelled) return;
        progressiveRef.current = null;
        renderedWidthRef.current = host.clientWidth;
        refreshArrows();
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      progressiveRef.current?.cancel();
      progressiveRef.current = null;
    };
    // zoom excluded — handled by changeZoom without a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicXmlUrl, musicXml, notes, refreshArrows]);

  // Re-layout once per settled width change (rotation, split-screen); on every
  // other size change (font loads, late layout shifts) just re-place the arrows
  // via rAF — they're anchored to real DOM geometry, so that's cheap and exact.
  useOsmdResize(hostRef, renderedWidthRef, renderSheet, refreshArrows);

  // While the cursor follows playback it auto-scrolls the sheet — but that would
  // fight the user trying to scroll back up to read. So we pause auto-follow for a
  // moment after any manual scroll gesture (wheel/touch), then resume. We watch
  // wheel/touch (real input) rather than scroll events, which fire for our own
  // programmatic scrollIntoView too.
  const lastGestureRef = useRef(0);
  useEffect(() => {
    const onGesture = () => {
      lastGestureRef.current = performance.now();
    };
    window.addEventListener("wheel", onGesture, { passive: true });
    window.addEventListener("touchmove", onGesture, { passive: true });
    return () => {
      window.removeEventListener("wheel", onGesture);
      window.removeEventListener("touchmove", onGesture);
    };
  }, []);

  // Note onsets (quarter-note beats), ascending — to snap the playback cursor to
  // the note currently SOUNDING so it dwells there for the note's full length.
  const noteStarts = useMemo(
    () =>
      [...new Set(notes.map((n) => n.beat_start ?? 0))].sort((a, b) => a - b),
    [notes],
  );

  // Playback cursor: follow the recording as it plays back over the graded sheet.
  // The playback beat increases continuously; snapping it back to the current
  // note's onset keeps the cursor ON that note until the next note begins (so a
  // half note holds the cursor for its 2 beats) instead of jumping ahead the
  // instant the note starts. Auto-scroll only when the user hasn't scrolled in the
  // last ~2.5s, so they can scroll up mid-playback; following resumes once they stop.
  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !loadedRef.current || loading) return;
    if (cursorBeat == null) {
      hideCursor(osmd);
      return;
    }
    let snapped = noteStarts.length ? noteStarts[0] : cursorBeat;
    for (const s of noteStarts) {
      if (s <= cursorBeat + 1e-3) snapped = s;
      else break;
    }
    const follow = performance.now() - lastGestureRef.current > 2500;
    placeCursorAtBeat(osmd, snapped, follow);
  }, [cursorBeat, noteStarts, zoom, loading]);

  return (
    <div className="annotated-score">
      <div className="score-toolbar">
        <span className="annotated-title">Your performance on the score</span>
        <span style={{ flex: 1 }} />
        <button
          className="zoom-btn sheet-export-btn"
          onClick={() => void exportSheet()}
          disabled={loading || exporting}
          aria-label="Save or share this annotated sheet as an image"
          title="Save / share this sheet as an image"
        >
          <ShareIcon />
        </button>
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
      </div>

      <div className="score-wrap annotated-wrap">
        {loading && (
          <div className="omr-status">
            <span className="spinner" /> Rendering notation…
          </div>
        )}
        {error && <p className="status-bad mono">Could not render score: {error}</p>}
        <div className="score-host" ref={hostRef} />
        {arrows.map((a) => (
          <span
            key={a.key}
            className="intonation-arrow"
            style={{ left: a.left, top: a.top, color: a.color }}
            title={a.label}
          >
            {a.dir === "up" ? "↑" : "↓"}
          </span>
        ))}
      </div>

      <ScoreLegend />
    </div>
  );
}

/** The colour/arrow key shown beneath the annotated sheet. */
function ScoreLegend() {
  return (
    <>
      <ul className="annotated-legend">
        <li>
          <span className="swatch" style={{ background: PITCH_COLOR.green }} /> In tune
        </li>
        <li>
          <span className="swatch" style={{ background: PITCH_COLOR.yellow }} /> Slightly off
        </li>
        <li>
          <span className="swatch" style={{ background: PITCH_COLOR.red }} /> Out of tune
        </li>
        <li>
          <span className="swatch" style={{ background: PITCH_COLOR.missing }} /> Not detected
        </li>
        <li className="legend-sep">
          <span className="arrow-key">↑</span> Played sharp
        </li>
        <li>
          <span className="arrow-key">↓</span> Played flat
        </li>
        <li className="legend-sep">
          <span className="swatch stem" style={{ background: RUSHED_COLOR }} /> Rushed (early)
        </li>
        <li>
          <span className="swatch stem" style={{ background: DRAGGING_COLOR }} /> Dragging (late)
        </li>
      </ul>
      <p className="hint" style={{ marginTop: 4 }}>
        Notehead colour = how far off · ↑/↓ = sharp/flat · stem colour = timing (black = on the
        beat). Hover an arrow for its exact cents.
      </p>
    </>
  );
}
