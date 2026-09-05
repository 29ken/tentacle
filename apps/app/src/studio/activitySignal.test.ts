import { beforeEach, describe, expect, it } from "vitest";
import { markPlaying, resetPlaying } from "../audio/playingSignal.ts";
import { markPresence, msSinceActivity, msSincePresence, resetPresence } from "./activitySignal.ts";

beforeEach(() => {
  resetPresence();
  resetPlaying();
});

describe("presence", () => {
  it("reads as never having happened until something does", () => {
    expect(msSincePresence(1000)).toBe(Infinity);
  });

  it("measures from the last sign of life, and only ever moves forward", () => {
    markPresence(1000);
    expect(msSincePresence(1500)).toBe(500);
    markPresence(900); // a late-delivered event must not rewind the clock
    expect(msSincePresence(1500)).toBe(500);
  });
});

describe("msSinceActivity", () => {
  it("takes the freshest of playing and presence", () => {
    markPlaying(1000);
    markPresence(2000);
    expect(msSinceActivity(2500)).toBe(500);
  });

  it("counts a take playing back, which the microphone cannot hear", () => {
    // The studio's blind spot: silent to the mic, and the most attentive minute
    // in the app. Presence alone has to be enough to keep the clock running.
    markPresence(3000);
    expect(msSinceActivity(3100)).toBe(100);
  });

  it("reads empty only when neither has happened", () => {
    expect(msSinceActivity(5000)).toBe(Infinity);
  });
});
