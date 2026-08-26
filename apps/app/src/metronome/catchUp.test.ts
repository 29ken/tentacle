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

  it("is inert on a nonsense period rather than looping or dividing by zero", () => {
    expect(catchUp(10.0, 20.0, 0, 0, 1, 4)).toBeNull();
    expect(catchUp(10.0, 20.0, PERIOD, 0, 1, 0)).toBeNull();
  });
});
