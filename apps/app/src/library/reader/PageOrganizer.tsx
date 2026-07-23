import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";

/**
 * One page of a composed document: a SOURCE page in the original (1-based), optionally cropped
 * to a normalised sub-rectangle. The organizer only ever sets `src`; the crop editor is what
 * fills `crop`. Both feed the same `composeCopy` in PdfReader.
 */
export interface PageOp {
  src: number;
  crop?: { x: number; y: number; w: number; h: number };
}

interface Item {
  /** Stable identity across reorder/duplicate — NOT the source page, which can repeat. */
  key: string;
  src: number;
}

/**
 * The page organizer: a gallery of every page you can drag to reorder, tap to select, then
 * duplicate, delete, or export.
 *
 * NON-DESTRUCTIVE. It never edits the open document — every action produces a new PDF (shared,
 * or saved to the Library as a copy) so the original is always intact. Reorder is a pointer
 * gesture, not HTML5 drag-and-drop, because DnD does not fire in WKWebView; a press-hold lifts a
 * tile and dragging it over its neighbours live-reorders (see `onTilePointerDown`).
 */
export function PageOrganizer({
  pageCount,
  renderThumb,
  onExport,
  onClose,
}: {
  pageCount: number;
  renderThumb: (n: number) => Promise<string | null>;
  onExport: (
    ops: PageOp[],
    mode: "share" | "library",
    onProgress: (done: number, total: number) => void,
  ) => Promise<string>;
  onClose: () => void;
}) {
  const [items, setItems] = useState<Item[]>(() =>
    Array.from({ length: pageCount }, (_, i) => ({ key: `p${i + 1}`, src: i + 1 })),
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [thumbs, setThumbs] = useState<Map<number, string>>(new Map());
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const keySeq = useRef(pageCount + 1);
  const holdTimer = useRef(0);
  const downPos = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);

  // Render a thumbnail for every distinct source page, once, through the reader's queue (the
  // render fn already serialises). Tiles show a page number until their thumbnail lands.
  useEffect(() => {
    let cancelled = false;
    const wanted = Array.from(new Set(items.map((it) => it.src))).filter((n) => !thumbs.has(n));
    if (wanted.length === 0) return;
    void (async () => {
      for (const n of wanted) {
        const url = await renderThumb(n);
        if (cancelled) return;
        if (url) setThumbs((prev) => new Map(prev).set(n, url));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  useEffect(
    () => () => {
      if (holdTimer.current) window.clearTimeout(holdTimer.current);
    },
    [],
  );

  const toggleSelect = (key: string): void =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  /** Live insertion-reorder: move `dragKey`'s item to wherever `overKey` sits. */
  const moveOver = (overKey: string): void => {
    const k = dragKey;
    if (!k || k === overKey) return;
    setItems((prev) => {
      const from = prev.findIndex((i) => i.key === k);
      const to = prev.findIndex((i) => i.key === overKey);
      if (from < 0 || to < 0 || from === to) return prev;
      const next = prev.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  const cancelHold = (): void => {
    if (holdTimer.current) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = 0;
    }
  };

  const onTilePointerDown = (e: ReactPointerEvent, key: string): void => {
    if (busy) return;
    const el = e.currentTarget as HTMLElement;
    const pid = e.pointerId;
    downPos.current = { x: e.clientX, y: e.clientY };
    // Press-hold to lift; a quick tap (hold never fires) is a select instead. A move before the
    // hold fires cancels it, so scrolling the gallery never turns into a drag.
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = 0;
      setDragKey(key);
      try {
        el.setPointerCapture(pid);
      } catch {
        /* capture can fail if the pointer already left */
      }
    }, 180);
  };

  const onTilePointerMove = (e: ReactPointerEvent): void => {
    if (!dragKey) {
      // Still deciding tap vs hold: a real move means the user is scrolling, so drop the hold.
      const d = downPos.current;
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) cancelHold();
      return;
    }
    e.preventDefault();
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const tile = hit?.closest?.("[data-pkey]") as HTMLElement | null;
    const overKey = tile?.dataset.pkey;
    if (overKey) moveOver(overKey);
  };

  const endTilePointer = (): void => {
    cancelHold();
    if (dragKey) suppressClick.current = true; // swallow the trailing click after a drag
    setDragKey(null);
    downPos.current = null;
  };

  const onTileClick = (key: string): void => {
    // A click that closed a drag is swallowed; a plain tap toggles selection.
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    toggleSelect(key);
  };

  const duplicateSelected = (): void => {
    if (selected.size === 0) return;
    setItems((prev) => {
      const next: Item[] = [];
      for (const it of prev) {
        next.push(it);
        if (selected.has(it.key)) next.push({ key: `d${keySeq.current++}`, src: it.src });
      }
      return next;
    });
    setSelected(new Set());
  };

  const deleteSelected = (): void => {
    if (selected.size === 0) return;
    setItems((prev) => {
      const next = prev.filter((it) => !selected.has(it.key));
      return next.length > 0 ? next : prev; // never leave an empty document
    });
    setSelected(new Set());
  };

  const run = async (which: "share-all" | "library-all" | "share-selected"): Promise<void> => {
    const chosen =
      which === "share-selected"
        ? items.filter((it) => selected.has(it.key))
        : items;
    if (chosen.length === 0) return;
    const ops: PageOp[] = chosen.map((it) => ({ src: it.src }));
    const mode = which === "library-all" ? "library" : "share";
    setStatus(null);
    setBusy({ done: 0, total: ops.length });
    try {
      const msg = await onExport(ops, mode, (done, total) => setBusy({ done, total }));
      setStatus(msg);
    } catch (err) {
      setStatus(err instanceof Error ? `Failed: ${err.message}` : "Export failed");
    } finally {
      setBusy(null);
    }
  };

  const selCount = selected.size;

  return createPortal(
    <div style={sheetStyle} onPointerUp={endTilePointer} onPointerCancel={endTilePointer}>
      <div style={headerStyle}>
        <button style={ghostBtnStyle} onClick={onClose} aria-label="Close">
          Done
        </button>
        <span style={headerTitleStyle}>Organize pages</span>
        <span style={headerHintStyle}>{items.length} pages</span>
      </div>

      <p style={tipStyle}>Hold a page to drag it. Tap to select.</p>

      <div style={gridStyle} onPointerMove={onTilePointerMove}>
        {items.map((it, idx) => {
          const url = thumbs.get(it.src);
          const isSel = selected.has(it.key);
          const isDrag = dragKey === it.key;
          return (
            <div
              key={it.key}
              data-pkey={it.key}
              style={tileStyle(isSel, isDrag)}
              onPointerDown={(e) => onTilePointerDown(e, it.key)}
              onClick={() => onTileClick(it.key)}
            >
              {url ? (
                <img src={url} alt="" style={tileImgStyle} draggable={false} />
              ) : (
                <span style={tilePlaceholderStyle}>p.{it.src}</span>
              )}
              <span style={tileBadgeStyle}>{idx + 1}</span>
              {isSel && <span style={tileCheckStyle}>✓</span>}
            </div>
          );
        })}
      </div>

      <div style={actionsStyle}>
        {selCount > 0 && (
          <>
            <button style={actionBtnStyle} onClick={duplicateSelected}>
              Duplicate ({selCount})
            </button>
            <button style={actionBtnStyle} onClick={deleteSelected}>
              Delete ({selCount})
            </button>
            <button style={actionBtnStyle} disabled={!!busy} onClick={() => void run("share-selected")}>
              Export selected
            </button>
          </>
        )}
        <button style={actionBtnStyle} disabled={!!busy} onClick={() => void run("share-all")}>
          Export all
        </button>
        <button style={primaryBtnStyle} disabled={!!busy} onClick={() => void run("library-all")}>
          {busy ? `Saving ${busy.done}/${busy.total}` : "Save copy"}
        </button>
      </div>

      {status && <p style={statusStyle}>{status}</p>}
    </div>,
    document.body,
  );
}

// --- styles ------------------------------------------------------------------
const sheetStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "#1c1c1e",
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
  borderBottom: "1px solid rgba(255,255,255,.1)",
};

const headerTitleStyle: CSSProperties = { flex: "1 1 auto", fontWeight: 600, fontSize: 16 };
const headerHintStyle: CSSProperties = { fontSize: 13, color: "rgba(255,255,255,.5)" };
const tipStyle: CSSProperties = {
  margin: 0,
  padding: "8px 14px 0",
  fontSize: 12,
  color: "rgba(255,255,255,.45)",
};

const gridStyle: CSSProperties = {
  flex: "1 1 auto",
  overflowY: "auto",
  WebkitOverflowScrolling: "touch",
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))",
  gap: 12,
  padding: 14,
  touchAction: "pan-y",
  alignContent: "start",
};

const tileStyle = (selected: boolean, dragging: boolean): CSSProperties => ({
  position: "relative",
  aspectRatio: "3 / 4",
  borderRadius: 8,
  overflow: "hidden",
  background: "#fff",
  border: selected ? "2px solid #4c9aff" : "1px solid rgba(255,255,255,.18)",
  opacity: dragging ? 0.55 : 1,
  transform: dragging ? "scale(1.04)" : "none",
  transition: "transform .1s, opacity .1s",
  cursor: "pointer",
  touchAction: "none",
  userSelect: "none",
  WebkitUserSelect: "none",
});

const tileImgStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "contain",
  display: "block",
  pointerEvents: "none",
};

const tilePlaceholderStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "#999",
  fontSize: 13,
};

const tileBadgeStyle: CSSProperties = {
  position: "absolute",
  bottom: 3,
  left: 4,
  minWidth: 18,
  height: 18,
  padding: "0 4px",
  borderRadius: 9,
  background: "rgba(0,0,0,.62)",
  color: "#fff",
  fontSize: 11,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const tileCheckStyle: CSSProperties = {
  position: "absolute",
  top: 3,
  right: 4,
  width: 20,
  height: 20,
  borderRadius: "50%",
  background: "#4c9aff",
  color: "#fff",
  fontSize: 12,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const actionsStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  padding: "10px 14px",
  borderTop: "1px solid rgba(255,255,255,.1)",
};

const actionBtnStyle: CSSProperties = {
  padding: "9px 14px",
  borderRadius: 10,
  border: "1px solid rgba(255,255,255,.2)",
  background: "transparent",
  color: "#fff",
  fontSize: 14,
  cursor: "pointer",
};

const primaryBtnStyle: CSSProperties = {
  ...actionBtnStyle,
  marginLeft: "auto",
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
  color: "rgba(255,255,255,.7)",
  textAlign: "center",
};
