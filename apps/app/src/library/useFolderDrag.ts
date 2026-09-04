import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { impactMedium, selectionChanged } from "../ui/haptics.ts";
import {
  DRAG,
  folderAtPoint,
  insertionIndex,
  mouseShouldDrag,
  touchIntent,
  type DragAxis,
  type DropTarget,
  type GridTile,
} from "./dragToFolder.ts";

/**
 * Drag a library tile — a document or a folder — around the grid, GoodNotes-style.
 *
 * One gesture, two outcomes:
 *   • dropped on the middle of a folder → the tile is filed into it (`onFile`): a
 *     document is shelved there, a folder nests inside it (GoodNotes-style subfolders);
 *   • dropped anywhere else in the grid → the tile is re-sorted to that spot
 *     (`onReorder`). Folders and documents share one order, so a folder can be dragged
 *     in between two scores and vice versa.
 * The dragged tile's own face is skipped by the hit-test, so a folder can't be dropped
 * into itself. Deeper cycles can't arise mid-drag — the grid shows one level at a time,
 * so a folder's descendants are never on screen while it's carried — and the store's
 * canNest guard (folderNest.ts) refuses them anyway.
 *
 * HTML5 drag-and-drop is a non-starter in the app's WKWebView, so this is a hand-rolled
 * pointer gesture:
 *   • Touch — press-and-hold a tile to "lift" it (a firm haptic confirms), then drag it
 *     where you want it. Moving before the hold fires means the user is scrolling the
 *     grid, so the lift is abandoned and the page scrolls as normal. Once lifted, a
 *     non-passive `touchmove` handler blocks the scroll for the rest of the drag.
 *   • Mouse / pen — press and move; there's nothing to disambiguate against a scroll, so a
 *     small travel starts the drag straight away.
 *
 * Drop targets (folder faces, plus the "←" breadcrumb for filing a tile up a level)
 * register their DOM node via `setTarget`, and every tile registers via `setTile`;
 * hit-testing reads their live rects each move so it stays correct even if the grid has
 * scrolled. A folder only accepts a drop on its centre (DRAG.FOLDER_CORE) — its outer
 * band belongs to reordering, so a piece can be dragged *past* a folder without being
 * filed into it.
 *
 * The ghost that follows the finger is positioned imperatively (`setGhostRef` + direct
 * transform writes) so a 60 Hz drag never re-renders the tile grid — only the low-frequency
 * `item` / `overId` / `insertAt` state does.
 */

/** The tile being dragged, in the terms the ghost and the drop rules need. */
export interface DragItem {
  /** Grid-order identity: a doc key, or `folder:<id>` (see libraryOrder.ts). */
  id: string;
  title: string;
  /** How the ghost draws itself. */
  face: "pdf" | "score" | "folder";
  /** Folder colour, for a `folder` ghost. */
  color?: string;
  /** How many things are in a dragged folder, so its ghost shows the same paper the
   *  tile does (see `FolderArt`). */
  sheets?: number;
}

export interface FolderDrag {
  /** The tile currently lifted for dragging (null when idle) — mounts the ghost. */
  item: DragItem | null;
  /** The folder (or ROOT_TARGET) the tile would be filed into right now, else null. */
  overId: string | null;
  /** Where the tile would be re-sorted to right now — an insertion index into the grid's
   *  current order, or null when it's over a folder (filing wins) or idle. */
  insertAt: number | null;
  /** Attach to a tile's face as `onPointerDown` to arm a drag. */
  startPress: (e: ReactPointerEvent, item: DragItem) => void;
  /** Ref callback for a drop target (a folder tile's face, or the root breadcrumb). */
  setTarget: (id: string, node: HTMLElement | null) => void;
  /** Ref callback for a grid tile, so reordering knows where everything sits. */
  setTile: (id: string, node: HTMLElement | null) => void;
  /** Ref callback for the drag-ghost element (position is written to it directly). */
  setGhostRef: (node: HTMLDivElement | null) => void;
}

export interface DragHandlers {
  /** Dropped on a folder / the root breadcrumb: file `itemId` there. */
  onFile: (itemId: string, targetId: string) => void;
  /** Dropped in the grid: re-sort `itemId` to `index` in the current order. */
  onReorder: (itemId: string, index: number) => void;
}

interface Press {
  item: DragItem;
  pointerId: number;
  startX: number;
  startY: number;
  touch: boolean;
  lifted: boolean;
  liftTimer: number | null;
  lastOver: string | null;
  lastInsert: number | null;
}

/**
 * @param ids The grid's item ids in render order — the sequence insertion indices are
 *            measured against, and the order in which tile rects are read.
 * @param axis How those tiles flow, so "before or after this one?" splits the right way —
 *             `grid` for the board of covers, `list` for the one-per-row list view.
 */
export function useFolderDrag(
  ids: string[],
  handlers: DragHandlers,
  axis: DragAxis = "grid",
): FolderDrag {
  const [item, setItem] = useState<DragItem | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);

  // Live maps of the DOM nodes we hit-test; rects are read on demand so scrolling (or a
  // re-sort mid-drag) can't stale them.
  const targets = useRef(new Map<string, HTMLElement>());
  const tiles = useRef(new Map<string, HTMLElement>());
  const setTarget = useCallback((id: string, node: HTMLElement | null) => {
    if (node) targets.current.set(id, node);
    else targets.current.delete(id);
  }, []);
  const setTile = useCallback((id: string, node: HTMLElement | null) => {
    if (node) tiles.current.set(id, node);
    else tiles.current.delete(id);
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

  // Keep the latest callbacks + render order reachable from the (stable) document listeners.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const idsRef = useRef(ids);
  idsRef.current = ids;
  // Kept in a ref for the same reason: flipping board ⇄ list mid-drag must not re-subscribe
  // the listeners, but the next move has to measure against the layout now on screen.
  const axisRef = useRef(axis);
  axisRef.current = axis;

  // The in-flight press. A ref (not state) so the once-installed listeners always read the
  // current gesture without re-subscribing.
  const press = useRef<Press | null>(null);

  const targetSnapshot = useCallback((): DropTarget[] => {
    const out: DropTarget[] = [];
    targets.current.forEach((node, id) => {
      const r = node.getBoundingClientRect();
      out.push({
        id,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        // A folder gives up its outer band to reordering; the breadcrumb (not a tile in
        // the grid) keeps its whole box — nothing is being re-sorted up in the header.
        core: tiles.current.has(id) ? DRAG.FOLDER_CORE : 1,
      });
    });
    return out;
  }, []);

  // Tile rects in render order, so an insertion index means what the grid shows.
  const tileSnapshot = useCallback((): GridTile[] => {
    const out: GridTile[] = [];
    for (const id of idsRef.current) {
      const node = tiles.current.get(id);
      if (!node) continue;
      const r = node.getBoundingClientRect();
      out.push({ id, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
    }
    return out;
  }, []);

  /** Resolve a pointer position into "file it here" or "re-sort it here". Filing wins: a
   *  tile over a folder's centre is being filed, not dragged past it. The dragged tile's
   *  own face is never a target — a folder can't be dropped into itself. */
  const resolve = useCallback(
    (x: number, y: number, dragged: DragItem): { over: string | null; insert: number | null } => {
      const over = folderAtPoint(x, y, targetSnapshot().filter((t) => t.id !== dragged.id));
      if (over) return { over, insert: null };
      return { over: null, insert: insertionIndex(x, y, tileSnapshot(), axisRef.current) };
    },
    [targetSnapshot, tileSnapshot],
  );

  // These are declared as refs-to-stable-fns so listener add/remove always pair up.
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
    setItem(null);
    setOverId(null);
    setInsertAt(null);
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
      const { over, insert } = resolve(x, y, p.item);
      p.lastOver = over;
      p.lastInsert = insert;
      impactMedium();
      document.body.classList.add("lib-dragging");
      setItem(p.item);
      setOverId(over);
      setInsertAt(insert);
      applyGhost();
    },
    [applyGhost, resolve],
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
    const { over, insert } = resolve(e.clientX, e.clientY, p.item);
    if (over !== p.lastOver) {
      p.lastOver = over;
      if (over) selectionChanged(); // a light tick as the ghost enters a folder
      setOverId(over);
    }
    if (insert !== p.lastInsert) {
      p.lastInsert = insert;
      setInsertAt(insert);
    }
  };

  onEndRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    if (p.lifted && e.type === "pointerup") {
      const { over, insert } = resolve(e.clientX, e.clientY, p.item);
      if (over) {
        handlersRef.current.onFile(p.item.id, over);
        impactMedium();
      } else if (insert != null) {
        handlersRef.current.onReorder(p.item.id, insert);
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
    (e: ReactPointerEvent, dragged: DragItem) => {
      // One gesture at a time; ignore secondary buttons / extra fingers.
      if (press.current) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;

      const touch = e.pointerType === "touch";
      press.current = {
        item: dragged,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        touch,
        lifted: false,
        liftTimer: null,
        lastOver: null,
        lastInsert: null,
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

  return { item, overId, insertAt, startPress, setTarget, setTile, setGhostRef };
}
