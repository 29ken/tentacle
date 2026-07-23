import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { impactMedium, selectionChanged } from "../ui/haptics.ts";
import type { LibraryDoc } from "./libraryDocs.ts";
import { DRAG, folderAtPoint, mouseShouldDrag, touchIntent, type DropTarget } from "./dragToFolder.ts";

/**
 * Drag a library document onto a folder, GoodNotes-style.
 *
 * HTML5 drag-and-drop is a non-starter in the app's WKWebView, so this is a hand-rolled
 * pointer gesture:
 *   • Touch — press-and-hold a tile to "lift" it (a firm haptic confirms), then drag onto
 *     a folder. Moving before the hold fires means the user is scrolling the grid, so the
 *     lift is abandoned and the page scrolls as normal. Once lifted, a non-passive
 *     `touchmove` handler blocks the scroll for the rest of the drag.
 *   • Mouse / pen — press and move; there's nothing to disambiguate against a scroll, so a
 *     small travel starts the drag straight away.
 *
 * Drop targets (folder tiles, plus the "← Library" breadcrumb for filing a doc back out)
 * register their DOM node via `setTarget`; hit-testing reads their live rects each move so
 * it stays correct even if the grid has scrolled. The single mutation on a successful drop
 * is the caller's `onDrop(docKey, targetId)`.
 *
 * The ghost that follows the finger is positioned imperatively (`setGhostRef` + direct
 * transform writes) so a 60 Hz drag never re-renders the tile grid — only the low-frequency
 * `dragDoc` / `overId` state does.
 */
export interface FolderDrag {
  /** The doc currently lifted for dragging (null when idle) — mounts the ghost. */
  dragDoc: LibraryDoc | null;
  /** The drop target under the pointer right now (folder id or ROOT_TARGET), else null. */
  overId: string | null;
  /** Attach to a doc tile's cover as `onPointerDown` to arm a drag. */
  startPress: (e: ReactPointerEvent, doc: LibraryDoc) => void;
  /** Ref callback for a drop target (a folder tile's face, or the root breadcrumb). */
  setTarget: (id: string, node: HTMLElement | null) => void;
  /** Ref callback for the drag-ghost element (position is written to it directly). */
  setGhostRef: (node: HTMLDivElement | null) => void;
}

interface Press {
  doc: LibraryDoc;
  pointerId: number;
  startX: number;
  startY: number;
  touch: boolean;
  lifted: boolean;
  liftTimer: number | null;
  lastOver: string | null;
}

export function useFolderDrag(onDrop: (docKey: string, targetId: string) => void): FolderDrag {
  const [dragDoc, setDragDoc] = useState<LibraryDoc | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  // Live map of drop-target nodes; rects are read on demand so scrolling can't stale them.
  const targets = useRef(new Map<string, HTMLElement>());
  const setTarget = useCallback((id: string, node: HTMLElement | null) => {
    if (node) targets.current.set(id, node);
    else targets.current.delete(id);
  }, []);

  // The ghost element + its latest position, driven imperatively to avoid per-move renders.
  const ghostEl = useRef<HTMLDivElement | null>(null);
  const pos = useRef({ x: 0, y: 0 });
  const applyGhost = useCallback(() => {
    const el = ghostEl.current;
    if (el) el.style.transform = `translate3d(${pos.current.x}px, ${pos.current.y}px, 0) translate(-50%, -62%)`;
  }, []);
  const setGhostRef = useCallback(
    (node: HTMLDivElement | null) => {
      ghostEl.current = node;
      if (node) applyGhost();
    },
    [applyGhost],
  );

  // Keep the latest onDrop reachable from the (stable) document listeners.
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  // The in-flight press. A ref (not state) so the once-installed listeners always read the
  // current gesture without re-subscribing.
  const press = useRef<Press | null>(null);

  const targetSnapshot = useCallback((): DropTarget[] => {
    const out: DropTarget[] = [];
    targets.current.forEach((node, id) => {
      const r = node.getBoundingClientRect();
      out.push({ id, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
    });
    return out;
  }, []);

  // These four are declared as refs-to-stable-fns so listener add/remove always pair up.
  const onMoveRef = useRef<(e: PointerEvent) => void>(() => {});
  const onEndRef = useRef<(e: PointerEvent) => void>(() => {});
  const onTouchMoveRef = useRef<(e: TouchEvent) => void>(() => {});

  // Stable wrappers with identities that never change across renders, so add- and
  // removeEventListener always pair up — the impls above are reassigned every render (to
  // stay fresh) and can't be registered directly, or a mid-drag re-render would leak them.
  const moveHandler = useRef((e: PointerEvent) => onMoveRef.current(e)).current;
  const endHandler = useRef((e: PointerEvent) => onEndRef.current(e)).current;
  const touchHandler = useRef((e: TouchEvent) => onTouchMoveRef.current(e)).current;

  // Tear down a gesture and reset all visible drag state.
  const cleanup = useCallback(() => {
    const p = press.current;
    if (p?.liftTimer != null) window.clearTimeout(p.liftTimer);
    press.current = null;
    document.removeEventListener("pointermove", moveHandler);
    document.removeEventListener("pointerup", endHandler);
    document.removeEventListener("pointercancel", endHandler);
    document.removeEventListener("touchmove", touchHandler);
    document.body.classList.remove("lib-dragging");
    setDragDoc(null);
    setOverId(null);
  }, [moveHandler, endHandler, touchHandler]);

  // Promote a pending press into an active drag.
  const lift = useCallback(
    (x: number, y: number) => {
      const p = press.current;
      if (!p || p.lifted) return;
      if (p.liftTimer != null) window.clearTimeout(p.liftTimer);
      p.liftTimer = null;
      p.lifted = true;
      pos.current = { x, y };
      const over = folderAtPoint(x, y, targetSnapshot());
      p.lastOver = over;
      impactMedium();
      document.body.classList.add("lib-dragging");
      setDragDoc(p.doc);
      setOverId(over);
      applyGhost();
    },
    [applyGhost, targetSnapshot],
  );

  onTouchMoveRef.current = (e: TouchEvent) => {
    // Once a tile is lifted, swallow scrolling for the rest of the drag. Before that, let
    // the grid scroll normally (the move is disambiguated in onMove).
    if (press.current?.lifted) e.preventDefault();
  };

  onMoveRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;

    if (!p.lifted) {
      if (p.touch) {
        if (touchIntent(dx, dy) === "scroll") cleanup(); // it's a scroll — let go of the tile
        return; // otherwise keep waiting for the hold timer
      }
      if (mouseShouldDrag(dx, dy)) lift(e.clientX, e.clientY);
      if (!press.current?.lifted) return;
    }

    pos.current = { x: e.clientX, y: e.clientY };
    applyGhost();
    const over = folderAtPoint(e.clientX, e.clientY, targetSnapshot());
    if (over !== p.lastOver) {
      p.lastOver = over;
      if (over) selectionChanged(); // a light tick as the ghost enters a folder
      setOverId(over);
    }
  };

  onEndRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    if (p.lifted && e.type === "pointerup") {
      const targetId = folderAtPoint(e.clientX, e.clientY, targetSnapshot());
      if (targetId) {
        onDropRef.current(p.doc.key, targetId);
        impactMedium();
      }
      // A drag also synthesizes a click; swallow it so the drop doesn't also open the doc
      // (or the folder it landed on).
      const swallow = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
        document.removeEventListener("click", swallow, true);
      };
      document.addEventListener("click", swallow, true);
      window.setTimeout(() => document.removeEventListener("click", swallow, true), 400);
    }
    cleanup();
  };

  const startPress = useCallback(
    (e: ReactPointerEvent, doc: LibraryDoc) => {
      // One gesture at a time; ignore secondary buttons / extra fingers.
      if (press.current) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;

      const touch = e.pointerType === "touch";
      press.current = {
        doc,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        touch,
        lifted: false,
        liftTimer: null,
        lastOver: null,
      };
      document.addEventListener("pointermove", moveHandler);
      document.addEventListener("pointerup", endHandler);
      document.addEventListener("pointercancel", endHandler);
      document.addEventListener("touchmove", touchHandler, { passive: false });

      if (touch) {
        const x = e.clientX;
        const y = e.clientY;
        press.current.liftTimer = window.setTimeout(() => lift(x, y), DRAG.LIFT_MS);
      }
    },
    [lift, moveHandler, endHandler, touchHandler],
  );

  // Drop any listeners if the component unmounts mid-gesture.
  useEffect(() => cleanup, [cleanup]);

  return { dragDoc, overId, startPress, setTarget, setGhostRef };
}
