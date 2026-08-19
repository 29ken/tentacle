import { describe, expect, it } from "vitest";
import {
  GRACE_MS,
  IDLE_GRACE_MS,
  LONG_GRACE_MS,
  RESUME_TRIES,
  STALL_MS,
  graceAfter,
  micAction,
  type MicHealth,
} from "./micWatchdog.ts";

const healthy: MicHealth = {
  now: 10_000,
  lastFrameAt: 10_000,
  graceUntil: 0,
  ctxState: "running",
  trackLive: true,
  attempts: 0,
};

describe("micAction", () => {
  it("leaves a mic that is still posting frames alone", () => {
    expect(micAction(healthy)).toBe("ok");
    // A quiet room still posts frames (silence carries an RMS), so a gap just
    // under the stall threshold is not yet evidence of anything.
    expect(micAction({ ...healthy, lastFrameAt: healthy.now - (STALL_MS - 1) })).toBe("ok");
  });

  it("waits out the grace window instead of judging a mic that just started", () => {
    expect(
      micAction({ ...healthy, lastFrameAt: 0, graceUntil: healthy.now + 1, trackLive: false }),
    ).toBe("wait");
  });

  it("resumes a context iOS parked while the app was away", () => {
    for (const state of ["suspended", "interrupted"]) {
      expect(micAction({ ...healthy, lastFrameAt: 0, ctxState: state })).toBe("resume");
    }
  });

  it("stops resuming and reopens the mic once resuming has not worked", () => {
    const parked = { ...healthy, lastFrameAt: 0, ctxState: "interrupted" };
    expect(micAction({ ...parked, attempts: RESUME_TRIES - 1 })).toBe("resume");
    expect(micAction({ ...parked, attempts: RESUME_TRIES })).toBe("restart");
  });

  it("reopens the mic when the context runs but no audio reaches it", () => {
    // The give-away for a stolen audio session: the context is healthy, the
    // track claims to be live, and yet the worklet has gone silent.
    expect(micAction({ ...healthy, lastFrameAt: healthy.now - STALL_MS })).toBe("restart");
  });

  it("reopens the mic the moment the capture track is muted or ended", () => {
    // Muted/ended tracks stay that way, so this doesn't wait out the stall.
    expect(micAction({ ...healthy, trackLive: false })).toBe("restart");
  });

  it("does not try to resume a closed context", () => {
    expect(micAction({ ...healthy, lastFrameAt: 0, ctxState: "closed" })).toBe("restart");
  });

  it("backs off only after several failed recoveries, and never gives up", () => {
    expect(graceAfter(0)).toBe(GRACE_MS);
    expect(graceAfter(4)).toBe(GRACE_MS);
    expect(graceAfter(5)).toBe(LONG_GRACE_MS);
    expect(graceAfter(9)).toBe(LONG_GRACE_MS);
    // Something outside our reach is holding the mic: keep checking, rarely.
    expect(graceAfter(10)).toBe(IDLE_GRACE_MS);
    expect(graceAfter(500)).toBe(IDLE_GRACE_MS);
  });
});
