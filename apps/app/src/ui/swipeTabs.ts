/**
 * Swipe-between-tabs gesture math (pure, unit-tested; the DOM wiring lives in
 * useSwipeTabs.ts).
 *
 * On a root tab a horizontal drag walks the bottom-nav order: a drag to the
 * RIGHT moves to the next tab on the right (Home → Community → …), a drag to
 * the LEFT moves back toward Home — you swipe toward where you want to go.
 *
 * Unlike the back gesture this is NOT edge-gated (it can start anywhere), so it
 * leans on a firmer threshold and a predominantly-horizontal test to stay out
 * of the way of vertical scrolling. Touches that start inside a horizontal
 * scroller (the home feed rails) or on the nav bar are filtered out by the hook
 * before the math ever runs.
 */

export interface SwipeTabsConfig {
  /** Horizontal travel needed to commit to a tab change (px). */
  minDx: number;
  /** Vertical drift allowed, as a fraction of the horizontal travel. */
  maxDyRatio: number;
  /** Past this much vertical travel a drag is treated as a scroll, not a swipe. */
  vCancelPx: number;
}

export const SWIPE_TABS: SwipeTabsConfig = { minDx: 64, maxDyRatio: 0.5, vCancelPx: 40 };

export interface SwipeTabsState {
  x0: number;
  y0: number;
}

/** Arm the tracker at the touch's origin. */
export function beginSwipe(x: number, y: number): SwipeTabsState {
  return { x0: x, y0: y };
}

/** "right"/"left" = commit to the next/previous tab; "cancel" = this touch can
 *  no longer become a tab swipe (it turned vertical); "track" = keep watching. */
export type SwipeTabsVerdict = "right" | "left" | "cancel" | "track";

export function moveSwipe(
  s: SwipeTabsState,
  x: number,
  y: number,
  cfg: SwipeTabsConfig = SWIPE_TABS,
): SwipeTabsVerdict {
  const dx = x - s.x0;
  const dy = Math.abs(y - s.y0);
  // Predominantly vertical → a scroll, stop tracking.
  if (dy > cfg.vCancelPx && dy > Math.abs(dx)) return "cancel";
  if (dy <= Math.abs(dx) * cfg.maxDyRatio) {
    if (dx >= cfg.minDx) return "right";
    if (dx <= -cfg.minDx) return "left";
  }
  return "track";
}
