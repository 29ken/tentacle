import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { impactMedium } from "../../ui/haptics.ts";
import { mouseShouldDrag, touchIntent } from "../dragToFolder.ts";
import { ORGANIZER_DRAG, carriedOrigin, edgeScrollStep, type LiftFrame } from "./pageOrganizerDrag.ts";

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

/** The page being carried: which one, and how big its tile was when it lifted. */
interface Carry {
  key: string;
  width: number;
  height: number;
}

/** The in-flight press on a tile, from pointerdown until the finger lets go. */
interface Press {
  key: string;
  el: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  touch: boolean;
  lifted: boolean;
  liftTimer: number | null;
}

/**
 * The page organizer: a gallery of every page you can drag to reorder, tap to select, then
 * duplicate, delete, or export.
 *
 * NON-DESTRUCTIVE. It never edits the open document — every action produces a new PDF (shared,
 * or saved to the Library as a copy) so the original is always intact.
 *
 * Reorder is a hand-rolled pointer gesture (HTML5 drag-and-drop does not fire in WKWebView),
 * built the same way as the Library grid's (useFolderDrag):
 *   • Touch — press-and-hold a page to lift it (a firm haptic confirms). Moving before the
 *     hold fires means the user is scrolling the gallery, so the lift is abandoned and the
 *     gallery scrolls as normal. Once lifted, a non-passive `touchmove` handler blocks the
 *     scroll for the rest of the drag.
 *   • Mouse / pen — press and move; a small travel starts the drag straight away.
 * The lifted page is carried under the finger: a same-size copy (`Carry` + `LiftFrame`)
 * rises off the grid exactly where the tile was and follows the pointer 1:1, positioned by
 * direct transform writes so a 60 Hz drag never re-renders the gallery. Its tile stays behind
 * as a dim slot, and dragging the copy over a neighbour live-reorders so the slot keeps up with
 * the finger. Carrying the page into the gallery's top or bottom band auto-scrolls it, so a
 * long score can be re-sorted across the fold in one gesture.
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
  const [carry, setCarry] = useState<Carry | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const keySeq = useRef(pageCount + 1);

  // Gesture state lives in refs: the document-level listeners are installed once per press
  // and must always see the live gesture without re-subscribing on every render.
  const press = useRef<Press | null>(null);
  const carryKey = useRef<string | null>(null);
  const frame = useRef<LiftFrame | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const orderChanged = useRef(false);
  const edgeLoop = useRef(0);
  const gridEl = useRef<HTMLDivElement | null>(null);
  const ghostEl = useRef<HTMLDivElement | null>(null);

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

  const toggleSelect = (key: string): void =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  /** Live insertion-reorder: move the carried page to wherever `overKey` sits. */
  const moveOver = (key: string, overKey: string): void => {
    if (key === overKey) return;
    setItems((prev) => {
      const from = prev.findIndex((i) => i.key === key);
      const to = prev.findIndex((i) => i.key === overKey);
      if (from < 0 || to < 0 || from === to) return prev;
      const next = prev.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      orderChanged.current = true;
      return next;
    });
  };

  // --- the carried page ------------------------------------------------------------------

  /** Put the carried page under the finger. Direct style write: no render per move. */
  const applyGhost = (): void => {
    const el = ghostEl.current;
    const f = frame.current;
    if (!el || !f) return;
    const { left, top } = carriedOrigin(f, pointer.current.x, pointer.current.y);
    el.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  };

  const setGhostRef = (node: HTMLDivElement | null): void => {
    ghostEl.current = node;
    if (!node) return;
    applyGhost();
    // The page pops up off the grid: scale + shadow animate on the face, never on the carried
    // box itself — a transition there would trail the finger.
    const face = node.firstElementChild as HTMLElement | null;
    if (face && typeof face.animate === "function") {
      face.animate(
        [
          { transform: "scale(1)", boxShadow: "0 0 0 rgba(0,0,0,0)" },
          { transform: `scale(${ORGANIZER_DRAG.SCALE})`, boxShadow: ghostFaceStyle.boxShadow as string },
        ],
        { duration: 140, easing: "ease-out" },
      );
    }
  };

  /** Which tile is under the finger? The carried copy is pointer-transparent, so the hit-test
   *  sees the gallery beneath it; hovering a neighbour moves the slot there. */
  const aim = (): void => {
    const key = carryKey.current;
    if (!key) return;
    const hit = document.elementFromPoint(pointer.current.x, pointer.current.y);
    const tile = hit?.closest?.("[data-pkey]") as HTMLElement | null;
    const overKey = tile?.dataset.pkey;
    if (overKey) moveOver(key, overKey);
  };

  // While a page is carried, nudge the gallery whenever the finger sits in an edge band — a
  // parked finger fires no pointermove, so this runs per frame, and re-aims after every nudge
  // because the tiles have moved under the (fixed-position) carried page.
  const edgeTick = (): void => {
    edgeLoop.current = 0;
    if (!carryKey.current) return;
    const grid = gridEl.current;
    if (grid) {
      const r = grid.getBoundingClientRect();
      const step = edgeScrollStep(pointer.current.y, r.top, r.bottom);
      if (step !== 0) {
        const before = grid.scrollTop;
        grid.scrollTop = before + step;
        if (grid.scrollTop !== before) aim();
      }
    }
    edgeLoop.current = requestAnimationFrame(edgeTick);
  };

  // --- the gesture ----------------------------------------------------------------------

  // Latest handler bodies, re-assigned every render so they see fresh closures…
  const onMoveRef = useRef<(e: PointerEvent) => void>(() => {});
  const onEndRef = useRef<(e: PointerEvent) => void>(() => {});
  const onTouchMoveRef = useRef<(e: TouchEvent) => void>(() => {});
  // …behind stable wrappers, so add- and removeEventListener always pair up.
  const moveHandler = useRef((e: PointerEvent) => onMoveRef.current(e)).current;
  const endHandler = useRef((e: PointerEvent) => onEndRef.current(e)).current;
  const touchHandler = useRef((e: TouchEvent) => onTouchMoveRef.current(e)).current;

  /** Tear down the gesture (lifted or not) and put the carried page back down. */
  const cleanup = (): void => {
    const p = press.current;
    if (p?.liftTimer != null) window.clearTimeout(p.liftTimer);
    press.current = null;
    document.removeEventListener("pointermove", moveHandler);
    document.removeEventListener("pointerup", endHandler);
    document.removeEventListener("pointercancel", endHandler);
    document.removeEventListener("touchmove", touchHandler);
    if (edgeLoop.current) cancelAnimationFrame(edgeLoop.current);
    edgeLoop.current = 0;
    carryKey.current = null;
    frame.current = null;
    setCarry(null);
  };
  const cleanupRef = useRef(cleanup);
  cleanupRef.current = cleanup;
  // Drop the listeners (and the carried page) if the organizer closes mid-gesture.
  useEffect(() => () => cleanupRef.current(), []);

  /** Promote the pending press into a carry: the tile rises where it is, under the finger. */
  const lift = (): void => {
    const p = press.current;
    if (!p || p.lifted) return;
    if (p.liftTimer != null) window.clearTimeout(p.liftTimer);
    p.liftTimer = null;
    p.lifted = true;
    const r = p.el.getBoundingClientRect();
    frame.current = {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      grabX: pointer.current.x,
      grabY: pointer.current.y,
    };
    orderChanged.current = false;
    carryKey.current = p.key;
    impactMedium();
    setCarry({ key: p.key, width: r.width, height: r.height });
    edgeLoop.current = requestAnimationFrame(edgeTick);
  };

  onTouchMoveRef.current = (e: TouchEvent) => {
    // Once a page is lifted, swallow scrolling for the rest of the drag. Before that, let the
    // gallery scroll normally (the move is disambiguated in onMove).
    if (press.current?.lifted) e.preventDefault();
  };

  onMoveRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!p.lifted) {
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      if (p.touch) {
        if (touchIntent(dx, dy) === "scroll") cleanup(); // it's a scroll — let go of the page
        return; // otherwise keep waiting for the hold timer
      }
      if (mouseShouldDrag(dx, dy)) lift();
      if (!press.current?.lifted) return;
    }
    applyGhost();
    aim();
  };

  onEndRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    if (p.lifted) {
      if (e.type === "pointerup" && orderChanged.current) impactMedium(); // set down somewhere new
      // A mouse drag also synthesizes a click on whatever the pointer lifted from; swallow it
      // so the drop doesn't also toggle that page's selection. It arrives in the same task as
      // this pointerup (a touch drag never sends one once its touchmove was blocked), so the
      // window only has to outlast that — kept short so the NEXT deliberate tap isn't eaten.
      const swallow = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
        document.removeEventListener("click", swallow, true);
      };
      document.addEventListener("click", swallow, true);
      window.setTimeout(() => document.removeEventListener("click", swallow, true), 150);
    }
    cleanup();
  };

  const onTilePointerDown = (e: ReactPointerEvent, key: string): void => {
    if (busy || press.current) return; // one gesture at a time; ignore extra fingers
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const touch = e.pointerType === "touch";
    pointer.current = { x: e.clientX, y: e.clientY };
    press.current = {
      key,
      el: e.currentTarget as HTMLElement,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      touch,
      lifted: false,
      liftTimer: null,
    };
    document.addEventListener("pointermove", moveHandler);
    document.addEventListener("pointerup", endHandler);
    document.addEventListener("pointercancel", endHandler);
    document.addEventListener("touchmove", touchHandler, { passive: false });
    // Touch: press-hold to lift; a quick tap (the hold never fires) is a select instead.
    if (touch) press.current.liftTimer = window.setTimeout(lift, ORGANIZER_DRAG.LIFT_MS);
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
  const carriedIdx = carry ? items.findIndex((it) => it.key === carry.key) : -1;
  const carried = carriedIdx >= 0 ? items[carriedIdx] : null;
  const carriedUrl = carried ? thumbs.get(carried.src) : undefined;

  return createPortal(
    <div style={sheetStyle}>
      <div style={headerStyle}>
        <button style={ghostBtnStyle} onClick={onClose} aria-label="Close">
          Done
        </button>
        <span style={headerTitleStyle}>Organize pages</span>
        <span style={headerHintStyle}>{items.length} pages</span>
      </div>

      <p style={tipStyle}>Hold a page to drag it. Tap to select.</p>

      <div ref={gridEl} style={gridStyle}>
        {items.map((it, idx) => {
          const url = thumbs.get(it.src);
          const isSel = selected.has(it.key);
          const isCarried = carry?.key === it.key;
          return (
            <div
              key={it.key}
              data-pkey={it.key}
              style={tileStyle(isSel, isCarried)}
              onPointerDown={(e) => onTilePointerDown(e, it.key)}
              onClick={() => toggleSelect(it.key)}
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

      {carry && carried && (
        // The page under the finger. Positioned by `applyGhost`; pointer-transparent so the
        // hit-test underneath still finds the gallery's tiles.
        <div
          ref={setGhostRef}
          data-carry={carry.key}
          style={ghostStyle(carry.width, carry.height)}
          aria-hidden="true"
        >
          <div style={ghostFaceStyle}>
            {carriedUrl ? (
              <img src={carriedUrl} alt="" style={tileImgStyle} draggable={false} />
            ) : (
              <span style={tilePlaceholderStyle}>p.{carried.src}</span>
            )}
            <span style={tileBadgeStyle}>{carriedIdx + 1}</span>
          </div>
        </div>
      )}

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

/** A tile in the gallery. While it's being carried it stays behind as a dim slot — the
 *  page itself is the copy under the finger — so the slot marks where it will land. */
const tileStyle = (selected: boolean, carried: boolean): CSSProperties => ({
  position: "relative",
  aspectRatio: "3 / 4",
  borderRadius: 8,
  // `clip`, not `hidden`: the thumbnail still gets rounded off, but the tile stays a plain box
  // rather than a scroll container. As a scroll container its aspect-ratio height stopped
  // counting toward the grid's row sizing (both engines), so the rows shrank to fit the
  // gallery and the pages overlapped each other — and the drop hit-test with them.
  overflow: "clip",
  background: "#fff",
  border: selected ? "2px solid #4c9aff" : "1px solid rgba(255,255,255,.18)",
  opacity: carried ? 0.3 : 1,
  transition: "opacity .12s",
  cursor: "pointer",
  // Vertical pans stay native so a swipe on a thumbnail scrolls the gallery; once a page is
  // lifted the gesture's touchmove handler blocks the scroll instead.
  touchAction: "pan-y",
  userSelect: "none",
  WebkitUserSelect: "none",
  // The lift is a press-hold, which must not also summon iOS's image callout.
  WebkitTouchCallout: "none",
});

/** The carried page's box: fixed to the viewport, moved by `applyGhost`, and transparent
 *  to pointers so the gallery beneath is still what gets hit-tested. */
const ghostStyle = (width: number, height: number): CSSProperties => ({
  position: "fixed",
  left: 0,
  top: 0,
  width,
  height,
  zIndex: 10,
  pointerEvents: "none",
  willChange: "transform",
});

const ghostFaceStyle: CSSProperties = {
  position: "relative",
  width: "100%",
  height: "100%",
  borderRadius: 8,
  overflow: "hidden",
  background: "#fff",
  border: "1px solid rgba(255,255,255,.18)",
  transform: `scale(${ORGANIZER_DRAG.SCALE})`,
  boxShadow: "0 16px 32px rgba(0,0,0,.5)",
};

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
