import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";

/** A normalised crop rectangle, all in 0..1 of the page. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Handle = "move" | "nw" | "ne" | "sw" | "se" | null;

const MIN = 0.08; // smallest crop, as a fraction of the page — a sliver is never useful

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * A Photos-style crop editor for one page. The page fills the frame; a crop rectangle with
 * corner handles sits over it, everything outside it dimmed. Drag the interior to move it, a
 * corner to resize. On confirm it hands back a normalised rect — PdfReader bakes it into a copy.
 *
 * The crop is stored 0..1 of the page, so it is resolution- and device-independent by
 * construction (the same reasoning pixel anchors use in exportPdf.ts).
 */
export function CropEditor({
  page,
  renderPreview,
  onExport,
  onClose,
}: {
  page: number;
  renderPreview: (n: number) => Promise<string | null>;
  onExport: (
    crop: CropRect,
    scope: "page" | "document",
    mode: "share" | "library",
    onProgress: (done: number, total: number) => void,
  ) => Promise<string>;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [aspect, setAspect] = useState(3 / 4); // w/h, updated from the loaded image
  const [rect, setRect] = useState<CropRect>({ x: 0, y: 0, w: 1, h: 1 });
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ handle: Handle; start: CropRect; px: number; py: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const u = await renderPreview(page);
      if (!cancelled) setUrl(u);
    })();
    return () => {
      cancelled = true;
    };
    // Load the preview once per page; `renderPreview` gets a fresh identity on each parent render
    // and is intentionally not a trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  /** The letterboxed image box within the frame, in client pixels. */
  const imageBox = (): { left: number; top: number; w: number; h: number } | null => {
    const el = frameRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const scale = Math.min(r.width / aspect, r.height);
    const w = aspect * scale;
    const h = scale;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, w, h };
  };

  const onHandleDown = (e: ReactPointerEvent, handle: Handle): void => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const box = imageBox();
    if (!box) return;
    dragRef.current = {
      handle,
      start: { ...rect },
      px: (e.clientX - box.left) / box.w,
      py: (e.clientY - box.top) / box.h,
    };
  };

  const onMove = (e: ReactPointerEvent): void => {
    const d = dragRef.current;
    const box = imageBox();
    if (!d || !box) return;
    e.preventDefault();
    const nx = (e.clientX - box.left) / box.w;
    const ny = (e.clientY - box.top) / box.h;
    const dx = nx - d.px;
    const dy = ny - d.py;
    const s = d.start;
    if (d.handle === "move") {
      const x = clamp01(s.x + dx > 1 - s.w ? 1 - s.w : s.x + dx < 0 ? 0 : s.x + dx);
      const y = clamp01(s.y + dy > 1 - s.h ? 1 - s.h : s.y + dy < 0 ? 0 : s.y + dy);
      setRect({ x, y, w: s.w, h: s.h });
      return;
    }
    // Resize by moving one corner; the opposite corner stays pinned.
    let left = s.x;
    let right = s.x + s.w;
    let top = s.y;
    let bottom = s.y + s.h;
    const west = d.handle === "nw" || d.handle === "sw";
    const north = d.handle === "nw" || d.handle === "ne";
    if (west) left = clamp01(Math.min(s.x + dx, right - MIN));
    else right = clamp01(Math.max(s.x + s.w + dx, left + MIN));
    if (north) top = clamp01(Math.min(s.y + dy, bottom - MIN));
    else bottom = clamp01(Math.max(s.y + s.h + dy, top + MIN));
    setRect({ x: left, y: top, w: right - left, h: bottom - top });
  };

  const onUp = (e: ReactPointerEvent): void => {
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
    dragRef.current = null;
  };

  const reset = (): void => setRect({ x: 0, y: 0, w: 1, h: 1 });

  const run = async (scope: "page" | "document", mode: "share" | "library"): Promise<void> => {
    setStatus(null);
    setBusy({ done: 0, total: 1 });
    try {
      const msg = await onExport(rect, scope, mode, (done, total) => setBusy({ done, total }));
      setStatus(msg);
    } catch (err) {
      setStatus(err instanceof Error ? `Failed: ${err.message}` : "Crop failed");
    } finally {
      setBusy(null);
    }
  };

  // Percent geometry for the on-screen crop box (relative to the letterboxed image, which the
  // inner element matches via the same aspect ratio).
  const pct = (v: number): string => `${v * 100}%`;
  const cropped = rect.w < 0.999 || rect.h < 0.999 || rect.x > 0.001 || rect.y > 0.001;

  return createPortal(
    <div style={sheetStyle}>
      <div style={headerStyle}>
        <button style={ghostBtnStyle} onClick={onClose} aria-label="Cancel">
          Cancel
        </button>
        <span style={headerTitleStyle}>Crop page {page}</span>
        <button style={ghostBtnStyle} onClick={reset} disabled={!cropped}>
          Reset
        </button>
      </div>

      <div style={stageStyle}>
        <div
          ref={frameRef}
          style={{ ...frameStyle, aspectRatio: `${aspect}` }}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        >
          {url ? (
            <img
              src={url}
              alt=""
              style={imgStyle}
              draggable={false}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth && img.naturalHeight) setAspect(img.naturalWidth / img.naturalHeight);
              }}
            />
          ) : (
            <span style={loadingStyle}>Loading…</span>
          )}

          {/* Four dim panels around the crop, so the kept region reads bright. */}
          <div style={{ ...dimStyle, top: 0, left: 0, right: 0, height: pct(rect.y) }} />
          <div style={{ ...dimStyle, bottom: 0, left: 0, right: 0, height: pct(1 - rect.y - rect.h) }} />
          <div style={{ ...dimStyle, top: pct(rect.y), left: 0, width: pct(rect.x), height: pct(rect.h) }} />
          <div
            style={{ ...dimStyle, top: pct(rect.y), right: 0, width: pct(1 - rect.x - rect.w), height: pct(rect.h) }}
          />

          {/* The crop box: move by its interior, resize by a corner. */}
          <div
            style={{
              ...cropBoxStyle,
              left: pct(rect.x),
              top: pct(rect.y),
              width: pct(rect.w),
              height: pct(rect.h),
            }}
            onPointerDown={(e) => onHandleDown(e, "move")}
          >
            <span style={{ ...handleStyle, top: -handleR, left: -handleR }} onPointerDown={(e) => onHandleDown(e, "nw")} />
            <span style={{ ...handleStyle, top: -handleR, right: -handleR }} onPointerDown={(e) => onHandleDown(e, "ne")} />
            <span style={{ ...handleStyle, bottom: -handleR, left: -handleR }} onPointerDown={(e) => onHandleDown(e, "sw")} />
            <span style={{ ...handleStyle, bottom: -handleR, right: -handleR }} onPointerDown={(e) => onHandleDown(e, "se")} />
          </div>
        </div>
      </div>

      <div style={actionsStyle}>
        <button style={actionBtnStyle} disabled={!!busy} onClick={() => void run("page", "share")}>
          Share cropped page
        </button>
        <button style={primaryBtnStyle} disabled={!!busy} onClick={() => void run("document", "library")}>
          {busy ? `Saving ${busy.done}/${busy.total}` : "Save cropped copy"}
        </button>
      </div>

      {status && <p style={statusStyle}>{status}</p>}
    </div>,
    document.body,
  );
}

// --- styles ------------------------------------------------------------------
const handleR = 11;

const sheetStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "#000",
  color: "#fff",
  display: "flex",
  flexDirection: "column",
  paddingTop: "env(safe-area-inset-top, 0px)",
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
};

const headerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "10px 14px",
};

const headerTitleStyle: CSSProperties = { flex: "1 1 auto", textAlign: "center", fontWeight: 600, fontSize: 16 };

const stageStyle: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
};

const frameStyle: CSSProperties = {
  position: "relative",
  maxWidth: "100%",
  maxHeight: "100%",
  touchAction: "none",
  userSelect: "none",
  WebkitUserSelect: "none",
};

const imgStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  objectFit: "fill",
  display: "block",
  pointerEvents: "none",
};

const loadingStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "rgba(255,255,255,.6)",
};

const dimStyle: CSSProperties = {
  position: "absolute",
  background: "rgba(0,0,0,.58)",
  pointerEvents: "none",
};

const cropBoxStyle: CSSProperties = {
  position: "absolute",
  border: "1px solid rgba(255,255,255,.9)",
  boxShadow: "0 0 0 1px rgba(0,0,0,.4)",
  touchAction: "none",
  cursor: "move",
};

const handleStyle: CSSProperties = {
  position: "absolute",
  width: handleR * 2,
  height: handleR * 2,
  borderRadius: "50%",
  background: "#fff",
  boxShadow: "0 1px 3px rgba(0,0,0,.5)",
  touchAction: "none",
};

const actionsStyle: CSSProperties = {
  display: "flex",
  gap: 10,
  padding: "10px 14px",
  justifyContent: "center",
  flexWrap: "wrap",
};

const actionBtnStyle: CSSProperties = {
  padding: "10px 16px",
  borderRadius: 10,
  border: "1px solid rgba(255,255,255,.25)",
  background: "transparent",
  color: "#fff",
  fontSize: 14,
  cursor: "pointer",
};

const primaryBtnStyle: CSSProperties = {
  ...actionBtnStyle,
  border: "none",
  background: "#4c9aff",
  fontWeight: 600,
};

const ghostBtnStyle: CSSProperties = {
  padding: "6px 10px",
  borderRadius: 8,
  border: "none",
  background: "transparent",
  color: "#4c9aff",
  fontSize: 15,
  fontWeight: 600,
  cursor: "pointer",
};

const statusStyle: CSSProperties = {
  margin: 0,
  padding: "0 14px 10px",
  fontSize: 13,
  color: "rgba(255,255,255,.75)",
  textAlign: "center",
};
