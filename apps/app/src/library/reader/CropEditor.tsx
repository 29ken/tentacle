import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { isFullPage, type PageCrop } from "../annot/exportPdf.ts";
import { useBackButton } from "../../ui/hardwareBack.ts";
import { useModalDialog } from "../../ui/useFocusTrap.ts";

/** A normalised crop rectangle, all in 0..1 of the page. The plan's own `PageCrop`. */
export type CropRect = PageCrop;

type Handle = "move" | "nw" | "ne" | "sw" | "se" | null;

const MIN = 0.08; // smallest crop, as a fraction of the page — a sliver is never useful

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const FULL: CropRect = { x: 0, y: 0, w: 1, h: 1 };

/**
 * A Photos-style crop editor over one page. The page fills the frame; a crop rectangle with
 * corner handles sits over it, everything outside it dimmed. Drag the interior to move it, a
 * corner to resize. It edits nothing itself: Apply hands the rectangle back to the organizer,
 * which puts it on every selected page — one rectangle for a run of pages is the common case
 * (a scan's margins are the same on every page) and it is what the organizer's selection is
 * for. The organizer then bakes it into whatever it outputs.
 *
 * The crop is stored 0..1 of the page, so it is resolution- and device-independent by
 * construction (the same reasoning pixel anchors use in exportPdf.ts).
 */
export function CropEditor({
  page,
  count,
  initial,
  renderPreview,
  onApply,
  onClose,
}: {
  /** The page shown, 1-based — the first of the selection. */
  page: number;
  /** How many pages the rectangle will be applied to (the whole selection). */
  count: number;
  /** The crop already on `page`, so re-opening the editor starts from it rather than from scratch. */
  initial?: CropRect;
  renderPreview: (n: number) => Promise<string | null>;
  /** Hand back the rectangle — or `undefined` when it keeps the whole page (a crop removed). */
  onApply: (crop: CropRect | undefined) => void;
  onClose: () => void;
}) {
  useBackButton(onClose); // Android Back closes the editor, like its Cancel
  // A modal of its own over the organizer's: portalled to the body, this editor is a SIBLING
  // of the organizer's aria-modal root, and WebKit treats everything outside the current
  // modal as absent — with no role here, Cancel, Reset and Apply were unreachable to
  // VoiceOver. The last visible aria-modal wins, so declaring one is the whole fix.
  const rootRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalDialog(rootRef, cancelRef);
  const [url, setUrl] = useState<string | null>(null);
  const [aspect, setAspect] = useState(3 / 4); // w/h, updated from the loaded image
  const [rect, setRect] = useState<CropRect>(() => (initial && !isFullPage(initial) ? { ...initial } : FULL));
  const [stage, setStage] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ handle: Handle; start: CropRect; px: number; py: number } | null>(null);

  /**
   * Measure the stage, and size the page frame in PIXELS from it.
   *
   * WHY NOT CSS: the frame used to be a flex item with only `aspect-ratio` + `max-width/height:
   * 100%`, and its one child (the page image) is absolutely positioned — so it had no content
   * to be sized by and laid out at 0×0 in both engines. Everything downstream divides by that
   * box: the crop rectangle drew at zero size, and a drag computed `(clientX - left) / 0`, i.e.
   * a NaN rectangle. Measuring the stage and giving the frame real numbers is what makes the
   * editor exist at all, and it also makes the frame EXACTLY the letterboxed image, so the
   * drag maths below is against the picture the user is actually looking at.
   */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = (): void => {
      const r = el.getBoundingClientRect();
      setStage((prev) => (prev.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height }));
    };
    measure();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  /** The page, letterboxed into the stage at its own aspect — the frame's size, in pixels. */
  const frameW = Math.max(0, Math.min(stage.w, stage.h * aspect));
  const frameH = aspect > 0 ? frameW / aspect : 0;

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

  /**
   * The page image's box in client pixels — the frame itself, which is sized to exactly that.
   * Null while it has no size: a drag against a zero-width box is a division by zero, and the
   * NaN rectangle it produces travels all the way into the export as an unusable crop.
   */
  const imageBox = (): { left: number; top: number; w: number; h: number } | null => {
    const el = frameRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) return null;
    return { left: r.left, top: r.top, w: r.width, h: r.height };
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
    if (!d || !box || !Number.isFinite(d.px) || !Number.isFinite(d.py)) return;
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

  const reset = (): void => setRect(FULL);

  // Percent geometry for the on-screen crop box (relative to the letterboxed image, which the
  // inner element matches via the same aspect ratio).
  const pct = (v: number): string => `${v * 100}%`;
  const cropped = !isFullPage(rect);
  const title = count > 1 ? `Crop ${count} pages` : `Crop page ${page}`;

  return createPortal(
    <div ref={rootRef} style={sheetStyle} role="dialog" aria-modal="true" aria-label={title}>
      <div style={headerStyle}>
        <button ref={cancelRef} style={ghostBtnStyle} onClick={onClose} aria-label="Cancel crop">
          Cancel
        </button>
        <span style={headerTitleStyle}>{title}</span>
        <button style={ghostBtnStyle} onClick={reset} disabled={!cropped}>
          Reset
        </button>
      </div>

      {count > 1 && (
        <p style={tipStyle}>Showing page {page}. The same rectangle is applied to all {count} selected pages.</p>
      )}

      <div ref={stageRef} style={stageStyle}>
        <div
          ref={frameRef}
          style={{ ...frameStyle, width: frameW, height: frameH }}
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
            data-crop-box
            style={{
              ...cropBoxStyle,
              left: pct(rect.x),
              top: pct(rect.y),
              width: pct(rect.w),
              height: pct(rect.h),
            }}
            onPointerDown={(e) => onHandleDown(e, "move")}
          >
            <span data-crop-handle="nw" style={{ ...handleStyle, top: -handleR, left: -handleR }} onPointerDown={(e) => onHandleDown(e, "nw")} />
            <span data-crop-handle="ne" style={{ ...handleStyle, top: -handleR, right: -handleR }} onPointerDown={(e) => onHandleDown(e, "ne")} />
            <span data-crop-handle="sw" style={{ ...handleStyle, bottom: -handleR, left: -handleR }} onPointerDown={(e) => onHandleDown(e, "sw")} />
            <span data-crop-handle="se" style={{ ...handleStyle, bottom: -handleR, right: -handleR }} onPointerDown={(e) => onHandleDown(e, "se")} />
          </div>
        </div>
      </div>

      <div style={actionsStyle}>
        <button style={primaryBtnStyle} onClick={() => onApply(cropped ? rect : undefined)}>
          {count > 1 ? `Apply to ${count} pages` : "Apply"}
        </button>
      </div>
    </div>,
    document.body,
  );
}

// --- styles ------------------------------------------------------------------
const handleR = 11;

const sheetStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  // Above the organizer (1100), which is what opens it.
  zIndex: 1110,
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

const headerTitleStyle: CSSProperties = { flex: "1 1 auto", textAlign: "center", fontWeight: 600, fontSize: "1rem" };

const tipStyle: CSSProperties = {
  margin: 0,
  padding: "0 14px",
  fontSize: "0.75rem",
  color: "rgba(255,255,255,.5)",
  textAlign: "center",
};

const stageStyle: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
};

// Sized in PIXELS by the component (see the stage measurement) — deliberately NOT by
// `aspect-ratio` + percentage maxima, which collapse to 0×0 around an absolutely-positioned
// child and take the whole editor's geometry with them.
const frameStyle: CSSProperties = {
  position: "relative",
  flex: "0 0 auto",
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

const primaryBtnStyle: CSSProperties = {
  flex: "1 1 auto",
  padding: "11px 16px",
  borderRadius: 10,
  border: "none",
  background: "#4c9aff",
  color: "#fff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const ghostBtnStyle: CSSProperties = {
  padding: "6px 10px",
  borderRadius: 8,
  border: "none",
  background: "transparent",
  color: "#4c9aff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};
