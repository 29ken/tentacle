import { describe, expect, it } from "vitest";
import { deadPointers, GESTURE_WATCHDOG_MS } from "./gestureWatchdog.ts";

describe("deadPointers", () => {
  /** A capture table as the reader keeps one: id → still-captured, or absent = never captured. */
  const table = (m: Record<number, boolean>) => (id: number) =>
    Object.prototype.hasOwnProperty.call(m, id) ? m[id] : undefined;

  it("reports a captured pointer that no longer holds its capture", () => {
    // THE WEDGE: a pinch's second finger went up, the pointerup never reached the handler, and
    // the gesture flag froze every render for the life of the reader.
    expect(deadPointers([1, 2], table({ 1: true, 2: false }))).toEqual([2]);
  });

  it("reports nothing while both fingers are genuinely still down", () => {
    // A reader holding a zoom steady to read a bar sends no events for seconds — the case a
    // time-based watchdog would get wrong, and the reason liveness is asked of the pointer.
    expect(deadPointers([1, 2], table({ 1: true, 2: true }))).toEqual([]);
  });

  it("never judges a pointer it could not capture", () => {
    // setPointerCapture is best-effort; guessing here would end real gestures.
    expect(deadPointers([1, 2], table({ 2: true }))).toEqual([]);
  });

  it("reports every dead pointer at once, so the map can drain in one pass", () => {
    expect(deadPointers([1, 2, 3], table({ 1: false, 2: false, 3: true }))).toEqual([1, 2]);
  });

  it("handles a gesture with no pointers left", () => {
    expect(deadPointers([], table({}))).toEqual([]);
  });

  it("checks often enough that a wedge is never user-visible", () => {
    expect(GESTURE_WATCHDOG_MS).toBeLessThanOrEqual(1000);
  });
});
