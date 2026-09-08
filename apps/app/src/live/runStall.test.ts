import { describe, expect, it } from "vitest";
import { FRAME_STALL_MS, stallVerdict } from "./runStall.ts";

describe("stallVerdict (a take the app was taken away from)", () => {
  it("grades on through ordinary frame jitter", () => {
    expect(stallVerdict(16, 4)).toBe("run"); // a frame
    expect(stallVerdict(250, 4)).toBe("run"); // a rough layout pass — still the same take
    expect(stallVerdict(FRAME_STALL_MS, 4)).toBe("run"); // the threshold itself is not a stall
  });

  it("ends a take the app was away from instead of finishing it for the player", () => {
    // 20 s of a call, 12 notes into a 40-note piece: the grading clock is now past the
    // last beat, which is exactly what used to read as a NATURAL completion — the 28
    // notes nobody heard graded "missing" and the resulting ~40/100 written to history.
    expect(stallVerdict(20_000, 12)).toBe("cut-short");
  });

  it("drops a run interrupted before anything was graded", () => {
    // Backgrounded during the count-in: there is no take to show a score for.
    expect(stallVerdict(20_000, -1)).toBe("abandon");
  });

  it("reads an unusable gap as no stall", () => {
    expect(stallVerdict(Number.NaN, 3)).toBe("run");
  });
});
