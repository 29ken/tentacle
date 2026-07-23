import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { impactMedium } from "../../ui/haptics.ts";
import { DRAG, mouseShouldDrag, touchIntent, travel } from "../dragToFolder.ts";
import { nearestDockSide, type DockSide } from "./dockDrag.ts";

/**
 * Drag the annotation tool bar to any screen edge.
 *
 * The same hand-rolled pointer gesture as `useFolderDrag` (HTML5 drag-and-drop is a
 * dead end in the app's WKWebView), tuned by the same `DRAG` constants so the two
 * drags feel like one idiom:
 *   • Touch — press-and-hold anywhere on the bar to lift it (a firm haptic confirms),
 *     then drag; release docks it at the nearest edge. Moving before the hold fires
 *     reads as scrolling the bar's own overflow strip, so the lift is abandoned and
 *     the strip scrolls as normal. Once lifted, a non-passive `touchmove` handler
 *     blocks scrolling for the rest of the drag.
 *   • Mouse / pen — press and move; nothing to disambiguate against, so a small
 *     travel starts the drag straight away.
 *
 * A lift lands on whatever button the finger happened to press, so the click that
 * iOS synthesizes on release is swallowed the same way `useFolderDrag` swallows the
 * tile-open click — a grabbed bar must never also fire the tool under the finger.
 * Releasing a lifted bar without real travel keeps the current side (a hold-and-let-go
 * is a change of mind, not a request to re-dock).
 */
export interface DockDrag {
  /** The edge the bar is docked to right now. */
  side: DockSide;
  /** Finger offset from the docked position while the bar is lifted, else null. */
  drag: { dx: number; dy: number } | null;
  /** Attach to the bar as `onPointerDown` to arm the gesture. */
  startPress: (e: ReactPointerEvent) => void;
}

interface Press {
  pointerId: number;
  startX: number;
  startY: number;
  touch: boolean;
  lifted: boolean;
  liftTimer: number | null;
  /** Latest offset, tracked pre-lift so a touch lift starts from the true position. */
  lastDx: number;
  lastDy: number;
}

export function useDockDrag(initialSide: DockSide, onLift?: () => void): DockDrag {
  const [side, setSide] = useState<DockSide>(initialSide);
  const [drag, setDrag] = useState<{ dx: number; dy: number } | null>(null);

  // The in-flight press. A ref (not state) so the once-installed listeners always read
  // the current gesture without re-subscribing.
  const press = useRef<Press | null>(null);

  // Keep the latest onLift reachable from the (stable) document listeners.
  const onLiftRef = useRef(onLift);
  onLiftRef.current = onLift;

  // Same stable-wrapper pattern as useFolderDrag: the impls are reassigned every render
  // (to stay fresh) and can't be registered directly, or a mid-drag re-render would leak
  // listeners — the wrappers' identities never change, so add/remove always pair up.
  const onMoveRef = useRef<(e: PointerEvent) => void>(() => {});
  const onEndRef = useRef<(e: PointerEvent) => void>(() => {});
  const onTouchMoveRef = useRef<(e: TouchEvent) => void>(() => {});
  const moveHandler = useRef((e: PointerEvent) => onMoveRef.current(e)).current;
  const endHandler = useRef((e: PointerEvent) => onEndRef.current(e)).current;
  const touchHandler = useRef((e: TouchEvent) => onTouchMoveRef.current(e)).current;

  const cleanup = useCallback(() => {
    const p = press.current;
    if (p?.liftTimer != null) window.clearTimeout(p.liftTimer);
    press.current = null;
    document.removeEventListener("pointermove", moveHandler);
    document.removeEventListener("pointerup", endHandler);
    document.removeEventListener("pointercancel", endHandler);
    document.removeEventListener("touchmove", touchHandler);
    setDrag(null);
  }, [moveHandler, endHandler, touchHandler]);

  const lift = useCallback(() => {
    const p = press.current;
    if (!p || p.lifted) return;
    if (p.liftTimer != null) window.clearTimeout(p.liftTimer);
    p.liftTimer = null;
    p.lifted = true;
    impactMedium();
    onLiftRef.current?.();
    setDrag({ dx: p.lastDx, dy: p.lastDy });
  }, []);

  onTouchMoveRef.current = (e: TouchEvent) => {
    // Once the bar is lifted, swallow scrolling for the rest of the drag. Before that,
    // let the bar's own overflow strip scroll normally (disambiguated in onMove).
    if (press.current?.lifted) e.preventDefault();
  };

  onMoveRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;
    p.lastDx = dx;
    p.lastDy = dy;

    if (!p.lifted) {
      if (p.touch) {
        if (touchIntent(dx, dy) === "scroll") cleanup(); // it's a scroll — let go of the bar
        return; // otherwise keep waiting for the hold timer
      }
      if (mouseShouldDrag(dx, dy)) lift();
      if (!press.current?.lifted) return;
    }

    setDrag({ dx, dy });
  };

  onEndRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    if (p.lifted && e.type === "pointerup") {
      // Only real travel re-docks; a hold-and-release stays put.
      if (travel(e.clientX - p.startX, e.clientY - p.startY) > DRAG.SCROLL_SLOP_PX) {
        const next = nearestDockSide(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
        if (next !== side) {
          setSide(next);
          impactMedium();
        }
      }
      // A drag also synthesizes a click; swallow it so dropping the bar doesn't also
      // press the tool button the finger grabbed it by.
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
    (e: ReactPointerEvent) => {
      // One gesture at a time; ignore secondary buttons / extra fingers.
      if (press.current) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;

      const touch = e.pointerType === "touch";
      press.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        touch,
        lifted: false,
        liftTimer: null,
        lastDx: 0,
        lastDy: 0,
      };
      document.addEventListener("pointermove", moveHandler);
      document.addEventListener("pointerup", endHandler);
      document.addEventListener("pointercancel", endHandler);
      document.addEventListener("touchmove", touchHandler, { passive: false });

      if (touch) {
        press.current.liftTimer = window.setTimeout(lift, DRAG.LIFT_MS);
      }
    },
    [lift, moveHandler, endHandler, touchHandler],
  );

  // Drop any listeners if the component unmounts mid-gesture.
  useEffect(() => cleanup, [cleanup]);

  return { side, drag, startPress };
}
