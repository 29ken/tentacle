import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import type { NoteResult } from "../api/client.ts";
import {
  type Arrow,
  clientPointToWrapSpace,
  colorNotes,
  computeArrows,
  DRAGGING_COLOR,
  fetchXml,
  makeBeatLookup,
  pitchColors,
  RUSHED_COLOR,
} from "./annotate.ts";
import {
  defaultZoom,
  hideCursor,
  placeCursorAtBeat,
  renderProgressively,
  useOsmdResize,
  usePinchZoom,
  type ProgressiveRender,
} from "../ui/osmdView.ts";
import { beatAtPoint } from "../ui/osmdGeom.ts";
import { describeCents, describeConfidence, describeGesture, describeTiming } from "./noteDetail.ts";
import { ShareIcon } from "../ui/icons.tsx";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";
import { annotatedScoreToPng } from "./exportScore.ts";
import { useTf } from "../i18n.ts";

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
  /**
   * Whether the per-note `confidence` from the server is a real detector confidence
   * (report.analysis.confidence_calibrated). Older servers sent a loudness proxy
   * there — meaningless as "confidence" — so the tap popup hides the Confidence row
   * unless this is true. Defaults to hidden.
   */
  confidenceCalibrated?: boolean;
}

/** A tapped note's detail popup: the result + where to anchor it (wrap content
 *  space). `flip` puts the card below the note instead of above (near the top edge). */
interface SelectedNote {
  res: NoteResult;
  left: number;
  top: number;
  flip: boolean;
}

export function AnnotatedScore({
  musicXmlUrl,
  musicXml,
  notes,
  cursorBeat,
  exportName,
  confidenceCalibrated = false,
}: AnnotatedScoreProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  // Latest results, so a zoom/resize re-render (no notes in scope) can re-place arrows.
  const notesRef = useRef<NoteResult[]>(notes);
  notesRef.current = notes;
  const loadedRef = useRef(false);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [arrows, setArrows] = useState<Arrow[]>([]);
  // The note whose detail popup is open (tap a note to inspect its cents/timing/
  // confidence). Positioned in the wrap's content space, like the arrows.
  const [selected, setSelected] = useState<SelectedNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Beat → graded result, for turning a tap location into the note that was tapped.
  const lookup = useMemo(() => makeBeatLookup(notes), [notes]);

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
    setSelected(null); // the layout (and thus popup anchors) is about to move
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

  // Two-finger pinch to zoom the annotated sheet (commits one re-render at the end;
  // the popup closes when a pinch starts so it doesn't float over a moving layout).
  const pinch = usePinchZoom(wrapRef, hostRef, {
    getZoom: () => zoomRef.current,
    commit: changeZoom,
    min: MIN_ZOOM,
    max: MAX_ZOOM,
    onStart: () => setSelected(null),
  });

  // Tap a note to open its detail popup (intonation, timing, confidence, approach);
  // tapping empty staff space closes it. Anchored at the tap in wrap content space.
  const handleTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (pinch.activeRef.current || loading) return;
      const osmd = osmdRef.current;
      const host = hostRef.current;
      const wrap = wrapRef.current;
      if (!osmd || !host || !wrap) return;
      const beat = beatAtPoint(osmd, host, e.clientX, e.clientY);
      const res = beat != null ? lookup(beat) : null;
      if (!res) {
        setSelected(null);
        return;
      }
      const wrapRect = wrap.getBoundingClientRect();
      const pt = clientPointToWrapSpace(e.clientX, e.clientY, wrapRect, wrap);
      // Keep the card on-screen: clamp its centre, and flip it below the note when
      // the tap is near the top edge (so it isn't clipped by the scroll container).
      const half = 116; // ~half the card's max width
      const minLeft = wrap.scrollLeft + half;
      const maxLeft = wrap.scrollLeft + wrap.clientWidth - half;
      const left = Math.max(minLeft, Math.min(maxLeft, pt.left));
      const flip = e.clientY - wrapRect.top < 150;
      setSelected({ res, left, top: pt.top, flip });
    },
    [lookup, loading, pinch],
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
      // Rendering is now content-first (viewport drawn, spinner dropped, rest of the
      // score finishing in the background). Wait for that finish so the PNG captures
      // the WHOLE sheet, not just the measures drawn above the fold. No-op once done.
      await progressiveRef.current?.complete;
      // Recompute the ↑/↓ overlays from the now-complete geometry: the `arrows`
      // state in scope may predate the background finish (it's refreshed a tick
      // later), and we want every below-the-fold note's arrow in the image.
      const osmd = osmdRef.current;
      let fullArrows = arrows;
      if (osmd) {
        try {
          fullArrows = computeArrows(osmd, notesRef.current, host);
        } catch {
          /* fall back to the on-screen arrows */
        }
      }
      const blob = await annotatedScoreToPng(host, wrap, fullArrows);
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
    setSelected(null);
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
        // Content first: draw enough to fill the viewport, drop the spinner and let
        // the user read/scroll, then finish the rest of the score in the background.
        // On a thousand-note piece this makes the sheet interactive in a frame or two
        // instead of after a multi-second whole-score layout.
        const prog = renderProgressively(osmd, { viewportEl: wrapRef.current, hostEl: host });
        progressiveRef.current = prog;
        await prog.done;
        if (cancelled) return;
        setLoading(false);
        renderedWidthRef.current = host.clientWidth;
        refreshArrows();
        await prog.complete; // background finish — everything below the fold lays out
        if (cancelled) return;
        progressiveRef.current = null;
        refreshArrows(); // re-place arrows now the full score's geometry is settled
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

  // Playback cursor: follow the recording as it plays back over the graded sheet. The
  // playback beat increases continuously and is handed over as-is: `placeCursorAtBeat`
  // resolves it against the SCORE's own entries, so the line still dwells on a note for
  // its full length (a half note holds it for its 2 beats) without jumping ahead.
  //
  // It used to be snapped here to the nearest graded-note onset instead, which cost the
  // ties: a tie is two noteheads sounding as one note, and grading — like the rest of the
  // pipeline — sees the merged note only, so its onsets can never name the second head and
  // the line sat on the tie's first note through the whole sustain. The score has both.
  // Auto-scroll only when the user hasn't scrolled in the last ~2.5s, so they can scroll up
  // mid-playback; following resumes once they stop.
  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !loadedRef.current || loading) return;
    if (cursorBeat == null) {
      hideCursor(osmd);
      return;
    }
    const follow = performance.now() - lastGestureRef.current > 2500;
    placeCursorAtBeat(osmd, cursorBeat, follow);
  }, [cursorBeat, zoom, loading]);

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

      <div
        className="score-wrap annotated-wrap"
        ref={wrapRef}
        onClick={handleTap}
        title="Tap a note to see how far off it was"
      >
        {loading && (
          <div className="omr-status">
            <span className="spinner" /> Rendering notation…
          </div>
        )}
        {error && <p className="status-bad mono">Could not render score: {error}</p>}
        <div className="score-host" ref={hostRef} />
        {arrows.map((a) => {
          // Severity without colour: a single thin arrow for "slightly off"
          // (yellow), a doubled + bold arrow for "out of tune" (red).
          const strong = a.grade === "red";
          return (
            <span
              key={a.key}
              className="intonation-arrow"
              style={{
                left: a.left,
                top: a.top,
                color: a.color,
                fontWeight: strong ? 900 : 600,
                fontSize: strong ? "1.2em" : "0.95em",
              }}
              title={a.label}
            >
              {strong ? (a.dir === "up" ? "⇈" : "⇊") : a.dir === "up" ? "↑" : "↓"}
            </span>
          );
        })}
        {selected && (
          <NoteDetailPopup
            sel={selected}
            showConfidence={confidenceCalibrated}
            onClose={() => setSelected(null)}
          />
        )}
      </div>

      <ScoreLegend />
    </div>
  );
}

/** The card shown when a note is tapped: its intonation, timing, the detector's
 *  confidence, and how the player approached the pitch (scoop / correction). */
function NoteDetailPopup({
  sel,
  showConfidence,
  onClose,
}: {
  sel: SelectedNote;
  showConfidence: boolean;
  onClose: () => void;
}) {
  const tf = useTf();
  const { res } = sel;
  const cents = describeCents(res);
  const timing = describeTiming(res);
  // Only meaningful when the server calibrated it (see AnnotatedScore prop); older
  // servers sent a loudness proxy, so we suppress the row rather than mislead.
  const conf = showConfidence ? describeConfidence(res) : null;
  const gesture = describeGesture(res);
  const isChord = !!res.chord_notes && res.chord_notes.length > 0;
  // For an undetected note only "Not detected" is meaningful — timing/confidence/
  // approach would be stale or empty, so hide them.
  const detected = res.detected_hz != null;
  return (
    <div
      className={`note-popup${sel.flip ? " below" : ""}`}
      style={{ left: sel.left, top: sel.top }}
      role="dialog"
      aria-label={tf("{note} — {grade}", { note: res.pitch_name, grade: tf(res.grade, {}) })}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        className="note-popup-close"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        aria-label="Close"
      >
        ×
      </button>
      <div className="note-popup-title">
        <span className="note-name">{res.pitch_name}</span>
        <span className={`grade-tag grade-${res.grade}`}>{res.grade}</span>
      </div>
      {isChord && (
        <div className="note-popup-chord">
          {res.chord_notes!.map((p, i) => (
            <span key={i} className={`chord-pitch grade-${p.grade}`}>
              {p.pitch_name}{" "}
              {p.assumed
                ? "with the lower note"
                : p.cents_off != null
                  ? `${p.cents_off > 0 ? "+" : ""}${Math.round(p.cents_off)}¢`
                  : p.played_name
                    ? `played ${p.played_name}?`
                    : "—"}
            </span>
          ))}
        </div>
      )}
      <dl className="note-popup-rows">
        {!isChord && (
          <div>
            <dt>Intonation</dt>
            <dd>{cents ? `${cents.value} ${cents.word}` : "Not detected"}</dd>
          </div>
        )}
        {detected && !!res.octave_off && (
          <div>
            <dt>Octave</dt>
            <dd>Right note, but {res.octave_off > 0 ? "an octave high" : "an octave low"}</dd>
          </div>
        )}
        {detected && timing && (
          <div>
            <dt>Timing</dt>
            <dd>{timing}</dd>
          </div>
        )}
        {detected && conf && (
          <div>
            <dt>Confidence</dt>
            <dd>{conf}</dd>
          </div>
        )}
        {detected && gesture && (
          <div className="note-popup-gesture">
            <dt>Approach</dt>
            <dd>{gesture}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** The colour/arrow key shown beneath the annotated sheet. */
function ScoreLegend() {
  const colors = pitchColors();
  return (
    <>
      <ul className="annotated-legend">
        <li>
          <span className="swatch" style={{ background: colors.green }} /> In tune
        </li>
        <li>
          <span className="swatch" style={{ background: colors.yellow }} /> Slightly off
        </li>
        <li>
          <span className="swatch" style={{ background: colors.red }} /> Out of tune
        </li>
        <li>
          <span className="swatch" style={{ background: colors.missing }} /> Not detected
        </li>
        <li className="legend-sep">
          <span className="arrow-key">↑↓</span> Slightly off (sharp / flat)
        </li>
        <li>
          <span className="arrow-key">⇈⇊</span> Out of tune (sharp / flat)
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
        beat). Tap any note for its exact cents, timing, confidence, and how you reached the pitch;
        pinch to zoom.
      </p>
    </>
  );
}
