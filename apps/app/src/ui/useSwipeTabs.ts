/**
 * Horizontal swipe between root tabs (Home · Community · Karaoke · Library ·
 * Account). Swipe right → next tab, swipe left → previous; you swipe toward the
 * tab you want.
 *
 * Pass the handler, or null on screens where paging doesn't apply (a pushed
 * view, an open overlay). Listeners are passive and attached once; the handler
 * is read through a ref at trigger time, so re-renders never re-bind.
 *
 * The gesture deliberately bows out of anything that owns horizontal dragging:
 * a touch starting inside a horizontal scroller (the home feed rails) or on the
 * bottom nav (which has its own press-and-hold scrub) never arms.
 */
import { useEffect, useRef } from "react";
import { beginSwipe, moveSwipe, type SwipeTabsState } from "./swipeTabs.ts";

/** True when the touch starts somewhere that already handles horizontal drags,
 *  so tab-paging should yield. Walks up from the touch target. */
function startsInHorizontalDragZone(target: EventTarget | null): boolean {
  let el = target instanceof Element ? target : null;
  while (el) {
    // The nav bar runs its own slide-to-pick scrub.
    if (el.classList.contains("bottom-nav")) return true;
    // A real horizontal scroller (feed rails) — let it scroll.
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflowX = getComputedStyle(el).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function useSwipeTabs(onSwipe: ((dir: "left" | "right") => void) | null): void {
  const action = useRef(onSwipe);
  action.current = onSwipe;

  useEffect(() => {
    let state: SwipeTabsState | null = null;

    const start = (e: TouchEvent) => {
      state =
        action.current && e.touches.length === 1 && !startsInHorizontalDragZone(e.target)
          ? beginSwipe(e.touches[0].clientX, e.touches[0].clientY)
          : null;
    };
    const move = (e: TouchEvent) => {
      if (!state || e.touches.length !== 1) {
        state = null;
        return;
      }
      const verdict = moveSwipe(state, e.touches[0].clientX, e.touches[0].clientY);
      if (verdict === "right" || verdict === "left") {
        state = null;
        action.current?.(verdict);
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
