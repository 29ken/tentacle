/**
 * The scheduler's throttle recovery. Covered as a pure function because the
 * scheduler itself needs an AudioContext and a live timer.
 */
import { describe, expect, it } from "vitest";
import { catchUp } from "./useMetronome.ts";

// 120bpm, 16th notes: 4 subdivisions per beat, 0.125s per tick.
const PERIOD = 60 / 120 / 4;

describe("catchUp", () => {
  it("returns null when the next tick is still ahead of the clock", () => {
    expect(catchUp(10.5, 10.0, PERIOD, 2, 7, 4)).toBeNull();
  });

  it("skips a throttled-away gap instead of scheduling it in the past", () => {
    // The tab went away for 4 seconds: 32 ticks at this period.
    const out = catchUp(10.0, 14.0, PERIOD, 0, 100, 4);
    expect(out).not.toBeNull();
    // Lands on or after now — nothing is scheduled behind the clock any more.
    expect(out!.nextTick).toBeGreaterThanOrEqual(14.0);
    // And within one period of it, so the beat resumes immediately.
    expect(out!.nextTick).toBeLessThan(14.0 + PERIOD);
  });

  it("keeps the bar phase across the gap so beat 1 stays beat 1", () => {
    // 8 ticks missed at 4 subdivisions = exactly 2 beats, sub back where it was.
    const out = catchUp(10.0, 10.0 + 8 * PERIOD, PERIOD, 0, 100, 4);
    expect(out!.sub).toBe(0);
    expect(out!.beat).toBe(102);
  });

  it("carries a part-beat gap into the sub index", () => {
    // 6 ticks missed = one beat and two subs.
    const out = catchUp(10.0, 10.0 + 6 * PERIOD, PERIOD, 0, 100, 4);
    expect(out!.sub).toBe(2);
    expect(out!.beat).toBe(101);
  });

  it("plays a tick that is only slightly late instead of skipping it", () => {
    // A ~150ms main-thread stall leaves the next tick ~30ms behind the clock. Web
    // Audio plays it a hair late; skipping it would punch a hole in the count-in.
    expect(catchUp(10.0, 10.03, PERIOD, 2, 7, 4)).toBeNull();
    // Right up to the tolerance itself, at a quarter-note period.
    expect(catchUp(10.0, 10.079, 0.5, 0, 7, 1)).toBeNull();
  });

  it("still skips once the tick is further behind than a click could sensibly land", () => {
    const out = catchUp(10.0, 10.2, 0.5, 0, 7, 1);
    expect(out).not.toBeNull();
    expect(out!.nextTick).toBeCloseTo(10.5, 6);
    expect(out!.beat).toBe(8);
  });

  it("shrinks the tolerance for fine subdivisions where the next sub-tick is closer", () => {
    // 300 bpm sixteenths: 50ms per tick. 30ms late is past half a period, so the
    // late sub-tick is dropped in favour of the one that is about to be due.
    const fine = 60 / 300 / 4;
    const out = catchUp(10.0, 10.03, fine, 1, 7, 4);
    expect(out).not.toBeNull();
    expect(out!.nextTick).toBeCloseTo(10.0 + fine, 6);
    expect(out!.sub).toBe(2);
  });

  it("is inert on a nonsense period rather than looping or dividing by zero", () => {
    expect(catchUp(10.0, 20.0, 0, 0, 1, 4)).toBeNull();
    expect(catchUp(10.0, 20.0, PERIOD, 0, 1, 0)).toBeNull();
  });
});
