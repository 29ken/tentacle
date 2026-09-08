/**
 * Coming back from the background. iOS parks a WKWebView's AudioContext while the app
 * is away and hands it back with `currentTime` frozen, which stops every loop in the
 * engine while `running` — and the Stop button — still say the metronome is playing.
 * These pin the recovery: resume only what is actually parked, and re-anchor the first
 * tick in FRONT of the clock we come back to.
 */
import { describe, expect, it, vi } from "vitest";

import { leadIn, rearmAfterInterruption, type ParkableClock } from "./useMetronome.ts";

/**
 * A context whose clock stops while it is parked, the way the real one does — the
 * frozen reading is exactly what a naive recovery would anchor on.
 */
function parked(state: string, frozenAt = 12.5) {
  let time = frozenAt;
  let current = state;
  return {
    get state() {
      return current as AudioContextState;
    },
    get currentTime() {
      return time;
    },
    resume: vi.fn(async () => {
      current = "running";
      time += 0.01; // the clock starts moving again the moment it is running
    }),
  } satisfies ParkableClock & { resume: ReturnType<typeof vi.fn> };
}

describe("rearmAfterInterruption", () => {
  it("resumes a suspended context and puts the next tick in front of the clock", async () => {
    const ctx = parked("suspended");
    // Where the transport was left: one tick queued just past the moment it froze, so
    // the scheduler's `nextTick < currentTime + ahead` can never come true again.
    const deadNextTick = 12.55;

    const anchor = await rearmAfterInterruption(ctx, 120, "click");

    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(anchor).not.toBeNull();
    expect(anchor!.nextTick).toBeGreaterThan(ctx.currentTime);
    expect(anchor!.nextTick).toBeGreaterThan(deadNextTick);
    // A half-beat of wind-up at 120 bpm, measured from the clock we came back to.
    expect(anchor!.nextTick).toBeCloseTo(ctx.currentTime + 0.25, 6);
    expect(anchor!.windup).toBeCloseTo(0.25, 6);
  });

  it("treats WebKit's interrupted state as parked too", async () => {
    // A phone call leaves the context "interrupted" — a state that is not in the spec's
    // union at all, so anything that only looks for "suspended" misses the case the
    // recovery exists for.
    const ctx = parked("interrupted");
    const anchor = await rearmAfterInterruption(ctx, 60, "click");
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(anchor).not.toBeNull();
  });

  it("leaves a running context alone", async () => {
    // An ordinary desktop tab switch: the clock never stopped, so re-anchoring would
    // only stutter a beat the player is still hearing.
    const ctx = parked("running");
    expect(await rearmAfterInterruption(ctx, 120, "click")).toBeNull();
    expect(ctx.resume).not.toHaveBeenCalled();
  });

  it("does not try to resurrect a closed context", async () => {
    const ctx = parked("closed");
    expect(await rearmAfterInterruption(ctx, 120, "click")).toBeNull();
    expect(ctx.resume).not.toHaveBeenCalled();
  });

  it("stays quiet when the OS refuses the resume", async () => {
    // The webview can turn visible before iOS hands the audio session back; the next
    // foreground event tries again, so a refusal must not throw or re-arm on a clock
    // that is still frozen.
    const ctx = {
      state: "suspended" as AudioContextState,
      currentTime: 12.5,
      resume: vi.fn(async () => {
        throw new Error("cannot resume");
      }),
    };
    expect(await rearmAfterInterruption(ctx, 120, "click")).toBeNull();
  });
});

describe("leadIn", () => {
  it("winds the arm up over a half-beat, capped for very slow tempos", () => {
    expect(leadIn(0, 120, "click")).toEqual({ nextTick: 0.25, windup: 0.25 });
    // 40 bpm would be a 0.75s wind-up; the cap keeps the start from stalling.
    expect(leadIn(0, 40, "click")).toEqual({ nextTick: 0.5, windup: 0.5 });
  });

  it("gives the count voice room for a word that starts before the beat", () => {
    // At 180 bpm a half-beat is 0.167s, less than the ~150ms head start "six" needs.
    const anchor = leadIn(4, 180, "count");
    expect(anchor.nextTick).toBeCloseTo(4.2, 6);
    expect(anchor.windup).toBeCloseTo(1 / 6, 6);
  });
});
