import { useCallback, useEffect, useRef, useState } from "react";
import { OpenSheetMusicDisplay, PointF2D } from "opensheetmusicdisplay";
import {
  defaultZoom,
  hideCursor,
  placeCursorAtBeat,
  renderProgressively,
  useOsmdResize,
  type ProgressiveRender,
} from "../ui/osmdView.ts";
import { readPersistedXml, writePersistedXml } from "./xmlStore.ts";

interface Overlay {
  left: number;
  top: number;
  width: number;
  height: number;
  measure: number;
}

interface ScoreViewProps {
  /** Absolute URL of the MusicXML to render. */
  musicXmlUrl?: string;
  /** Raw MusicXML to render directly (e.g. a generated scale). Takes precedence. */
  musicXml?: string;
  /** music21 measure numbers the pipeline flagged for review (1-based). */
  flaggedMeasures?: number[];
  /**
   * Playback position to mark with OSMD's cursor line, in quarter-note beats from
   * the top of the piece (the unit `ExpectedNote.beat_start` uses). null/undefined
   * hides the line.
   */
  cursorBeat?: number | null;
  /**
   * Seek: tap anywhere on the notation (or drag the cursor line itself) to call
   * this with the beat that was landed on. Omit to disable seeking.
   */
  onSeekBeat?: (beat: number) => void;
}

// Stable default so callers passing nothing don't churn the load effect.
const NO_FLAGS: number[] = [];

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.2;
// Phones start further out — the desktop default oversizes the engraving there.
const DEFAULT_ZOOM = defaultZoom(0.5, 0.35);
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

/**
 * Cache fetched MusicXML by URL so re-opening a score (or remounting after a
 * zoom/navigation change) skips the network round-trip and re-download. Failed
 * fetches are evicted so a later attempt can retry. LRU-bounded: big scores are
 * multi-MB strings and a browse session would otherwise grow this forever.
 *
 * Backed by a durable Cache Storage tier (xmlStore) so a score the player has
 * already viewed renders from disk on the next app launch — the server only ever
 * parses and serves it once.
 */
const xmlCache = new Map<string, Promise<string>>();
const XML_CACHE_MAX = 12;
function loadMusicXml(url: string): Promise<string> {
  let pending = xmlCache.get(url);
  if (pending) {
    // Refresh recency (Map preserves insertion order — oldest is first).
    xmlCache.delete(url);
    xmlCache.set(url, pending);
    return pending;
  }
  pending = (async () => {
    const persisted = await readPersistedXml(url);
    if (persisted != null) return persisted;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`could not load MusicXML (${r.status})`);
    const text = await r.text();
    void writePersistedXml(url, text); // persist for future launches (fire-and-forget)
    return text;
  })();
  pending.catch(() => xmlCache.delete(url));
  xmlCache.set(url, pending);
  if (xmlCache.size > XML_CACHE_MAX) {
    const oldest = xmlCache.keys().next().value;
    if (oldest !== undefined) xmlCache.delete(oldest);
  }
  return pending;
}

/** The beat of the note nearest a click/drag point on the rendered sheet. */
function beatAtPoint(
  osmd: OpenSheetMusicDisplay,
  host: HTMLElement,
  clientX: number,
  clientY: number,
): number | null {
  try {
    const rect = host.getBoundingClientRect();
    // OSMD geometry is in "units": 10 px per unit, scaled by the current zoom.
    const unit = ((osmd as any).EngravingRules?.UnitInPixels ?? 10) * ((osmd as any).zoom ?? 1);
    const pos = new PointF2D((clientX - rect.left) / unit, (clientY - rect.top) / unit);
    const gs = (osmd as any).GraphicSheet ?? (osmd as any).graphic;
    let gNote: any = null;
    if (gs?.GetNearestNote) gNote = gs.GetNearestNote(pos, new PointF2D(15, 15));
    else if (gs?.GetNearestVoiceEntry) gNote = gs.GetNearestVoiceEntry(pos)?.notes?.[0];
    const ts = gNote?.sourceNote?.getAbsoluteTimestamp?.();
    return ts ? ts.RealValue * 4 : null;
  } catch {
    return null;
  }
}

/**
 * Renders MusicXML with OpenSheetMusicDisplay, with zoom controls and an overlay
 * highlight on flagged measures (used by the OMR review; library passes []).
 * Highlighting is best-effort from OSMD geometry; the page renders on a white
 * canvas regardless of app theme so notation stays legible.
 *
 * With `cursorBeat`/`onSeekBeat` it also shows a playback line and lets the user
 * tap the sheet (or drag the line) to seek.
 */
export function ScoreView({
  musicXmlUrl,
  musicXml,
  flaggedMeasures = NO_FLAGS,
  cursorBeat,
  onSeekBeat,
}: ScoreViewProps) {
  // Content key (not array identity) so an inline `flaggedMeasures={[]}` from a
  // parent that re-renders every frame (e.g. during live play) doesn't reload OSMD.
  const flaggedKey = flaggedMeasures.join(",");
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  const [overlays, setOverlays] = useState<Overlay[]>([]);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Latest props/state as refs, so the one render path below can stay stable
  // (identity-wise) and be shared by load, zoom and resize without re-wiring.
  const zoomRef = useRef(zoom);
  const flaggedRef = useRef(flaggedMeasures);
  flaggedRef.current = flaggedMeasures;
  const cursorBeatRef = useRef(cursorBeat);
  cursorBeatRef.current = cursorBeat;
  // Host width the sheet was last laid out for — lets the resize handler skip
  // re-renders when the width is back unchanged (rotate → rotate back).
  const renderedWidthRef = useRef(-1);
  // In-flight progressive (chunked) render of the initial load, so a zoom/resize
  // render or an unmount can supersede it instead of racing it.
  const progressiveRef = useRef<ProgressiveRender | null>(null);

  /** Geometry-dependent decoration applied after any render: flag overlays + the
   * cursor line. Both read OSMD's laid-out geometry, so they must run post-render. */
  const decorate = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;
    renderedWidthRef.current = host.clientWidth;
    setOverlays(computeOverlays(osmd, flaggedRef.current));
    if (cursorBeatRef.current != null) placeCursorAtBeat(osmd, cursorBeatRef.current, false);
  }, []);

  /** The single synchronous OSMD render path (zoom, resize): layout at the current
   * zoom, then re-derive everything that depends on geometry. Supersedes any
   * in-flight progressive load render so the two don't fight over the canvas. */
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
    decorate();
  }, [decorate]);

  // Re-layout once per settled width change (rotation, split-screen) instead of
  // OSMD's autoResize, which re-rendered the whole score per resize burst and
  // froze playback for seconds on phones. Width unchanged → no work at all.
  useOsmdResize(hostRef, renderedWidthRef, renderSheet);

  // ---- playback cursor line + tap/drag-to-seek -------------------------------
  const seekDragRef = useRef<{ pointerId: number; beat: number | null } | null>(null);
  const suppressClickRef = useRef(false);

  // Place/hide the line whenever the beat (or zoom/load, which move geometry) changes.
  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !loadedRef.current || loading) return;
    if (cursorBeat == null) {
      hideCursor(osmd);
      return;
    }
    placeCursorAtBeat(osmd, cursorBeat, true);
  }, [cursorBeat, zoom, loading]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onSeekBeat || loading) return;
    // Only a grab ON (near) the cursor line starts a drag — anywhere else must
    // keep scrolling the sheet. Taps elsewhere seek via the click handler.
    const el: HTMLElement | undefined = (osmdRef.current as any)?.cursor?.cursorElement;
    if (!el || el.style.display === "none") return;
    const r = el.getBoundingClientRect();
    if (
      e.clientX < r.left - 22 || e.clientX > r.right + 22 ||
      e.clientY < r.top - 10 || e.clientY > r.bottom + 10
    ) {
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    seekDragRef.current = { pointerId: e.pointerId, beat: null };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = seekDragRef.current;
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!drag || e.pointerId !== drag.pointerId || !osmd || !host) return;
    const beat = beatAtPoint(osmd, host, e.clientX, e.clientY);
    if (beat != null) {
      drag.beat = beat;
      placeCursorAtBeat(osmd, beat, false); // live line preview while dragging
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = seekDragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    seekDragRef.current = null;
    suppressClickRef.current = true; // the up also fires a click — swallow it
    if (drag.beat != null) onSeekBeat?.(drag.beat);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeekBeat || loading || !loadedRef.current) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;
    const beat = beatAtPoint(osmd, host, e.clientX, e.clientY);
    if (beat != null) onSeekBeat(beat);
  };

  const changeZoom = useCallback(
    (next: number) => {
      const z = clampZoom(next);
      setZoom(z);
      zoomRef.current = z;
      renderSheet();
    },
    [renderSheet],
  );

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;

    setLoading(true);
    setError(null);
    setOverlays([]);
    loadedRef.current = false;

    const osmd =
      osmdRef.current ??
      new OpenSheetMusicDisplay(host, {
        // autoResize off: useOsmdResize above re-lays-out once per real width
        // change, instead of a full render per resize event (and one more right
        // after load) — the main cost behind slow loads and rotation freezes.
        autoResize: false,
        backend: "svg",
        drawingParameters: "compact",
        drawTitle: false,
      });
    osmdRef.current = osmd;

    (async () => {
      try {
        // Raw MusicXML (a generated scale) renders directly; otherwise fetch the URL.
        const xml = musicXml ?? (musicXmlUrl ? await loadMusicXml(musicXmlUrl) : "");
        if (!xml) throw new Error("no MusicXML source provided");
        if (cancelled) return;
        await osmd.load(xml);
        if (cancelled) return;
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
        decorate();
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
    // zoom intentionally excluded — zoom changes go through changeZoom (no reload).
    // flaggedKey (content) instead of the array identity avoids reload-per-frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicXmlUrl, musicXml, flaggedKey]);

  return (
    <div className="score-viewer">
      <div className="score-toolbar">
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
        <button
          className="text-btn"
          onClick={() => changeZoom(DEFAULT_ZOOM)}
          disabled={loading || zoom === DEFAULT_ZOOM}
        >
          Reset
        </button>
      </div>

      <div
        className="score-wrap"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => (seekDragRef.current = null)}
        onClick={handleClick}
        style={onSeekBeat ? { cursor: "pointer" } : undefined}
        title={onSeekBeat ? "Tap a note to listen from there; drag the line to seek" : undefined}
      >
        {loading && (
          <div className="omr-status">
            <span className="spinner" /> Rendering notation…
          </div>
        )}
        {error && <p className="status-bad mono">Could not render score: {error}</p>}
        <div className="score-host" ref={hostRef} />
        {overlays.map((o) => (
          <div
            key={o.measure}
            className="score-flag"
            title={`Measure ${o.measure} — flagged for review`}
            style={{ left: o.left, top: o.top, width: o.width, height: o.height }}
          />
        ))}
      </div>
    </div>
  );
}

/** Read OSMD's per-measure geometry and turn flagged measures into pixel rects. */
function computeOverlays(osmd: OpenSheetMusicDisplay, flagged: number[]): Overlay[] {
  if (!flagged.length) return [];
  const wanted = new Set(flagged);
  const out: Overlay[] = [];
  try {
    // 1 OSMD unit -> px, including the current zoom (the SVG scales by zoom).
    const unit = ((osmd as any).EngravingRules?.UnitInPixels ?? 10) * ((osmd as any).zoom ?? 1);
    const list: any[][] = (osmd as any).GraphicSheet?.MeasureList ?? [];
    for (const perStaff of list) {
      for (const gm of perStaff) {
        if (!gm) continue;
        const num: number | undefined = gm.MeasureNumber ?? gm.parentSourceMeasure?.MeasureNumber;
        if (num == null || !wanted.has(num)) continue;
        const bb = gm.PositionAndShape;
        if (!bb) continue;
        const pos = bb.AbsolutePosition;
        const size = bb.Size ?? bb.BoundingRectangle;
        if (!pos || !size) continue;
        out.push({
          measure: num,
          left: pos.x * unit,
          top: pos.y * unit,
          width: (size.width ?? size.Width ?? 0) * unit,
          height: (size.height ?? size.Height ?? 0) * unit,
        });
        break;
      }
    }
  } catch {
    return [];
  }
  return out;
}
