import { useCallback, useEffect, useRef, useState } from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";

interface Overlay {
  left: number;
  top: number;
  width: number;
  height: number;
  measure: number;
}

interface ScoreViewProps {
  /** Absolute URL of the MusicXML to render. */
  musicXmlUrl: string;
  /** music21 measure numbers the pipeline flagged for review (1-based). */
  flaggedMeasures: number[];
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.2;
const DEFAULT_ZOOM = 0.5;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

/**
 * Cache fetched MusicXML by URL so re-opening a score (or remounting after a
 * zoom/navigation change) skips the network round-trip and re-download. Failed
 * fetches are evicted so a later attempt can retry.
 */
const xmlCache = new Map<string, Promise<string>>();
function loadMusicXml(url: string): Promise<string> {
  let pending = xmlCache.get(url);
  if (!pending) {
    pending = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`could not load MusicXML (${r.status})`);
      return r.text();
    });
    pending.catch(() => xmlCache.delete(url));
    xmlCache.set(url, pending);
  }
  return pending;
}

/**
 * Renders MusicXML with OpenSheetMusicDisplay, with zoom controls and an overlay
 * highlight on flagged measures (used by the OMR review; library passes []).
 * Highlighting is best-effort from OSMD geometry; the page renders on a white
 * canvas regardless of app theme so notation stays legible.
 */
export function ScoreView({ musicXmlUrl, flaggedMeasures }: ScoreViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  const [overlays, setOverlays] = useState<Overlay[]>([]);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const applyZoom = useCallback(
    (z: number) => {
      const osmd = osmdRef.current;
      if (!osmd || !loadedRef.current) return;
      osmd.zoom = z;
      osmd.render();
      setOverlays(computeOverlays(osmd, flaggedMeasures));
    },
    [flaggedMeasures],
  );

  const changeZoom = useCallback(
    (next: number) => {
      const z = clampZoom(next);
      setZoom(z);
      applyZoom(z);
    },
    [applyZoom],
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
        autoResize: true,
        backend: "svg",
        drawingParameters: "compact",
        drawTitle: false,
      });
    osmdRef.current = osmd;

    (async () => {
      try {
        const xml = await loadMusicXml(musicXmlUrl);
        if (cancelled) return;
        await osmd.load(xml);
        if (cancelled) return;
        osmd.zoom = zoom;
        osmd.render();
        loadedRef.current = true;
        if (!cancelled) setOverlays(computeOverlays(osmd, flaggedMeasures));
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // zoom intentionally excluded — zoom changes go through applyZoom (no reload).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicXmlUrl, flaggedMeasures]);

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

      <div className="score-wrap">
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
