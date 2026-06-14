import { useEffect, type MutableRefObject, type RefObject } from "react";
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";

/**
 * Shared performance plumbing for the OSMD viewers (ScoreView, AnnotatedScore).
 *
 * Both components used to rely on OSMD's `autoResize`, which re-lays-out the
 * ENTIRE score synchronously on every window-resize burst with no check that
 * the width actually changed. On a phone, one orientation flip fires several
 * resize events spaced past OSMD's 200 ms debounce, so rotating and rotating
 * back could queue four full re-layouts back to back — seconds of blocked main
 * thread during which the playback cursor (and the whole UI) froze. The hook
 * here replaces that: one debounced re-layout per settled WIDTH change, and
 * none at all when the width comes back unchanged (rotate → rotate back).
 */

/** Wait this long after the last size change before re-laying-out, so a
 * rotation (which fires several resize events as bars/insets settle) costs
 * one render, not one per event. */
const RESIZE_DEBOUNCE_MS = 300;

/** Viewport width at or under which we consider the device a phone. Sits
 * between styles.css's 419px (narrow phone) and 880px (wide) breakpoints. */
const PHONE_MAX_WIDTH = 600;

/**
 * Starting zoom for an OSMD viewer: phones get a smaller value — the desktop
 * default engraves far too large on a ~400px-wide screen. Read once at module
 * use; the user can still zoom freely afterwards.
 */
export function defaultZoom(desktop: number, phone: number): number {
  if (typeof window === "undefined") return desktop;
  return window.innerWidth <= PHONE_MAX_WIDTH ? phone : desktop;
}

/**
 * Width-aware replacement for OSMD's `autoResize`.
 *
 * Watches the host's size; when it SETTLES at a width different from the one
 * the score was last rendered at (`renderedWidthRef`, stamped by the caller
 * after every render), runs `relayout` — exactly once. Height-only changes
 * (including the ones OSMD's own render causes) never re-render, which also
 * makes the observer loop-proof. `onAnySizeChange`, when given, runs on every
 * observed change via rAF — for cheap decoration fix-ups (overlay arrows) that
 * must track font loads / late layout shifts without a full re-layout.
 *
 * `relayout` and `onAnySizeChange` must be referentially stable (useCallback).
 */
export function useOsmdResize(
  hostRef: RefObject<HTMLDivElement>,
  renderedWidthRef: MutableRefObject<number>,
  relayout: () => void,
  onAnySizeChange?: () => void,
): void {
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    let timer = 0;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (onAnySizeChange) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(onAnySizeChange);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (host.clientWidth !== renderedWidthRef.current) relayout();
      }, RESIZE_DEBOUNCE_MS);
    });
    ro.observe(host);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [hostRef, renderedWidthRef, relayout, onAnySizeChange]);
}

/**
 * Warm the notation engine while the user is still on the home screen: the
 * OSMD bundle (~1 MB) lives in a lazy chunk that otherwise downloads + parses
 * only when the first score view opens — a visible chunk of its load time on
 * a phone. Fire-and-forget; failures just mean the lazy import pays as before.
 * (setTimeout, not requestIdleCallback — WebKit/iOS doesn't implement rIC.)
 */
export function prefetchScoreViewers(delayMs = 1500): () => void {
  const t = window.setTimeout(() => {
    void import("../omr/ScoreView.tsx").catch(() => undefined);
    void import("../scoring/AnnotatedScore.tsx").catch(() => undefined);
  }, delayMs);
  return () => window.clearTimeout(t);
}

/**
 * Position OSMD's playback cursor (the vertical line) at a beat — quarter notes
 * from the top, the unit the scoring timeline uses. OSMD's iterator timestamps
 * are in whole notes, so beat = RealValue * 4. Best-effort across OSMD versions.
 *
 * Shared by ScoreView (live-play follow + seek) and AnnotatedScore (recording-
 * playback follow). It continues forward from the last placement so advancing
 * the cursor per frame stays O(notes) overall, rewinding only on a backward seek.
 */
export function placeCursorAtBeat(
  osmd: OpenSheetMusicDisplay,
  beat: number,
  scroll: boolean,
): void {
  try {
    const cursor = (osmd as any).cursor;
    if (!cursor) return;
    const lastBeat: number | undefined = cursor.__tentacleBeat;
    const it0 = cursor.Iterator ?? cursor.iterator;
    if (lastBeat === undefined || beat < lastBeat || !it0 || it0.EndReached) {
      cursor.reset();
    }
    const it = cursor.Iterator ?? cursor.iterator;
    while (it && !it.EndReached && (it.currentTimeStamp?.RealValue ?? 0) * 4 < beat - 1e-3) {
      it.moveToNext();
    }
    cursor.__tentacleBeat = beat;
    cursor.update();
    cursor.show();
    const el: HTMLElement | undefined = cursor.cursorElement;
    if (el) {
      el.style.touchAction = "none";
      el.style.cursor = "ew-resize";
      if (scroll) el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  } catch {
    /* cursor is decorative — never break rendering over it */
  }
}

/** Hide OSMD's cursor line (best-effort; safe across versions). */
export function hideCursor(osmd: OpenSheetMusicDisplay): void {
  try {
    const cursor = (osmd as any).cursor;
    cursor?.hide();
    if (cursor) cursor.__tentacleBeat = undefined;
  } catch {
    /* decorative — ignore */
  }
}
