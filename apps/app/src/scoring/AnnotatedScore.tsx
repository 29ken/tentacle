import { useCallback, useEffect, useRef, useState } from "react";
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
const DEFAULT_ZOOM = 0.6;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

interface AnnotatedScoreProps {
  /** Absolute URL of the MusicXML to render (library / built-in pieces). */
  musicXmlUrl?: string;
  /** Raw MusicXML to render directly (an uploaded piece). Takes precedence. */
  musicXml?: string;
  /** The graded per-note results to paint onto the notation. */
  notes: NoteResult[];
}

export function AnnotatedScore({ musicXmlUrl, musicXml, notes }: AnnotatedScoreProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  // Latest results, so a zoom/resize re-render (no notes in scope) can re-place arrows.
  const notesRef = useRef<NoteResult[]>(notes);
  notesRef.current = notes;
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [arrows, setArrows] = useState<Arrow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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

  const changeZoom = useCallback(
    (next: number) => {
      const z = clampZoom(next);
      setZoom(z);
      const osmd = osmdRef.current;
      if (!osmd) return;
      osmd.zoom = z;
      try {
        osmd.render();
        refreshArrows();
      } catch {
        /* a render during teardown is harmless */
      }
    },
    [refreshArrows],
  );

  // Load → colour → render → place arrows, whenever the source or the results change.
  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    setLoading(true);
    setError(null);
    setArrows([]);

    const osmd =
      osmdRef.current ??
      new OpenSheetMusicDisplay(host, {
        autoResize: true,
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
        osmd.zoom = zoom;
        osmd.render();
        if (!cancelled) refreshArrows();
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // zoom excluded — handled by changeZoom without a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicXmlUrl, musicXml, notes, refreshArrows]);

  // OSMD's autoResize re-lays-out the notation AFTER the first render (once it has
  // measured the real container width), which moves every note — so arrows computed
  // right after that first render would land wrong until something nudged them. Watch
  // the host's rendered size and re-place the arrows on every re-layout / font load /
  // window resize, via rAF so we read geometry only after the browser finishes layout.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => refreshArrows());
    });
    ro.observe(host);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [refreshArrows]);

  return (
    <div className="annotated-score">
      <div className="score-toolbar">
        <span className="annotated-title">Your performance on the score</span>
        <span style={{ flex: 1 }} />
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
