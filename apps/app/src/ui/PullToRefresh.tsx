import { useEffect, useRef, useState, type ReactNode } from "react";
import { impactMedium } from "./haptics.ts";

/**
 * Swipe-down-to-refresh, like a native feed. Wrap a tab's content; when the page
 * is scrolled to the top and the user drags down past a threshold, `onRefresh` runs
 * and a spinner shows until it resolves.
 *
 * The app scrolls on the window (no inner scroll container), so this watches
 * `window.scrollY` and only hijacks the gesture while at the top pulling down —
 * normal scrolling is untouched. Touch listeners are attached natively (not via
 * React's passive synthetic handlers) so `preventDefault` can suppress the rubber-
 * band overscroll while pulling.
 *
 * `onRefresh` should be stable (memoized) — it re-wires the listeners when it changes.
 */
export function PullToRefresh({
  onRefresh,
  children,
}: {
  onRefresh: () => Promise<unknown> | unknown;
  children: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState(0); // visual pull distance (px), damped
  const [refreshing, setRefreshing] = useState(false);

  // Latest `refreshing` for the native handlers (which close over the first render).
  const refreshingRef = useRef(false);
  refreshingRef.current = refreshing;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const THRESHOLD = 72; // px past which a release triggers a refresh
    const MAX_PULL = 110; // clamp the travel
    const DAMP = 0.5; // resistance, so the page doesn't track the finger 1:1

    const atTop = () => (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
    let startY = 0;
    let active = false;
    // True once this pull has gone past THRESHOLD. Drives the one haptic that
    // matters here: the moment releasing would actually refresh. Without it the
    // threshold is invisible — you either guess or watch the spinner. Latched so
    // it ticks once per crossing, not on every touchmove past the line.
    let armed = false;

    const onStart = (e: TouchEvent) => {
      if (refreshingRef.current || e.touches.length !== 1 || !atTop()) return;
      startY = e.touches[0].clientY;
      active = true;
      armed = false;
    };

    const onMove = (e: TouchEvent) => {
      if (!active || refreshingRef.current) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0 || !atTop()) {
        if (active) {
          active = false;
          armed = false;
          setPull(0);
        }
        return;
      }
      e.preventDefault(); // suppress native overscroll while we own the gesture
      const p = Math.min(MAX_PULL, dy * DAMP);
      // Tick on the way in only. Dragging back below re-arms silently, so
      // hovering on the line can't machine-gun the taptic engine.
      if (p >= THRESHOLD) {
        if (!armed) {
          armed = true;
          impactMedium();
        }
      } else {
        armed = false;
      }
      setPull(p);
    };

    const onEnd = () => {
      if (!active) return;
      active = false;
      setPull((p) => {
        if (p >= THRESHOLD && !refreshingRef.current) {
          setRefreshing(true);
          Promise.resolve(onRefresh()).finally(() => {
            setRefreshing(false);
            setPull(0);
          });
          return THRESHOLD; // hold the spinner gap open while refreshing
        }
        return 0;
      });
    };

    host.addEventListener("touchstart", onStart, { passive: true });
    host.addEventListener("touchmove", onMove, { passive: false });
    host.addEventListener("touchend", onEnd, { passive: true });
    host.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      host.removeEventListener("touchstart", onStart);
      host.removeEventListener("touchmove", onMove);
      host.removeEventListener("touchend", onEnd);
      host.removeEventListener("touchcancel", onEnd);
    };
  }, [onRefresh]);

  const offset = refreshing ? 56 : pull;
  // Snap back with a transition only when the finger is up (refreshing or released).
  const settling = refreshing || !pull;
  const progress = Math.min(1, pull / 72);

  return (
    <div className="ptr" ref={hostRef}>
      <div
        className={["ptr-indicator", refreshing ? "ptr-spinning" : ""].join(" ")}
        style={{
          height: offset,
          opacity: refreshing ? 1 : progress,
        }}
        aria-hidden={!refreshing && pull === 0}
      >
        <span
          className="spinner"
          style={refreshing ? undefined : { transform: `rotate(${progress * 270}deg)` }}
        />
      </div>
      <div
        className="ptr-content"
        style={{
          transform: offset ? `translateY(${offset}px)` : undefined,
          transition: settling ? "transform 280ms var(--spring)" : "none",
        }}
      >
        {children}
      </div>
    </div>
  );
}
