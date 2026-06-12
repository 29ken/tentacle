/**
 * Left-edge swipe-right = back, app-wide (the phone back gesture).
 *
 * Pass the current view's back action, or null on screens with nowhere to go
 * back to (home). Listeners are passive and attached once; the action is read
 * through a ref at trigger time, so re-renders never re-bind.
 */
import { useEffect, useRef } from "react";
import { beginSwipe, moveSwipe, type SwipeState } from "./swipeBack.ts";

export function useSwipeBack(onBack: (() => void) | null): void {
  const action = useRef(onBack);
  action.current = onBack;

  useEffect(() => {
    let state: SwipeState | null = null;

    const start = (e: TouchEvent) => {
      state =
        action.current && e.touches.length === 1
          ? beginSwipe(e.touches[0].clientX, e.touches[0].clientY)
          : null;
    };
    const move = (e: TouchEvent) => {
      if (!state || e.touches.length !== 1) {
        state = null;
        return;
      }
      const verdict = moveSwipe(state, e.touches[0].clientX, e.touches[0].clientY);
      if (verdict === "back") {
        state = null;
        action.current?.();
      } else if (verdict === "cancel") {
        state = null;
      }
    };
    const end = () => {
      state = null;
    };

    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", end, { passive: true });
    window.addEventListener("touchcancel", end, { passive: true });
    return () => {
      window.removeEventListener("touchstart", start);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", end);
    };
  }, []);
}
