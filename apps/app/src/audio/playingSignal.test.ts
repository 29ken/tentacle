import { afterEach, describe, expect, it } from "vitest";
import { markPlaying, msSincePlaying, resetPlaying } from "./playingSignal.ts";

afterEach(() => resetPlaying());

describe("playingSignal", () => {
  it("reports Infinity before anything has played", () => {
    resetPlaying();
    expect(msSincePlaying(1000)).toBe(Infinity);
  });

  it("measures elapsed time since the last mark", () => {
    markPlaying(1000);
    expect(msSincePlaying(1000)).toBe(0);
    expect(msSincePlaying(1600)).toBe(600);
  });

  it("is monotonic — an older timestamp never moves the mark backwards", () => {
    markPlaying(2000);
    markPlaying(1500); // stale frame arriving late
    expect(msSincePlaying(2000)).toBe(0);
    expect(msSincePlaying(2300)).toBe(300);
  });

  it("never reports negative elapsed for a clock that appears to go backwards", () => {
    markPlaying(5000);
    expect(msSincePlaying(4000)).toBe(0);
  });

  it("reset clears the activity", () => {
    markPlaying(1000);
    resetPlaying();
    expect(msSincePlaying(1000)).toBe(Infinity);
  });
});
