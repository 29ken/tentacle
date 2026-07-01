import { describe, expect, it } from "vitest";
import { isValidTimeline } from "./scoreCache.ts";
import { timelineKey } from "../api/client.ts";

describe("isValidTimeline", () => {
  it("accepts a well-formed timeline (notes array + numeric tempo)", () => {
    expect(isValidTimeline({ tempo_bpm: 120, notes: [] })).toBe(true);
    expect(
      isValidTimeline({ tempo_bpm: 96, notes: [{ index: 0, pitch_name: "A4" }] }),
    ).toBe(true);
  });

  it("rejects blobs that would feed the grader an unusable score", () => {
    expect(isValidTimeline(null)).toBe(false);
    expect(isValidTimeline(undefined)).toBe(false);
    expect(isValidTimeline("not-json")).toBe(false);
    expect(isValidTimeline({ tempo_bpm: 120 })).toBe(false); // no notes
    expect(isValidTimeline({ notes: [] })).toBe(false); // no tempo
    expect(isValidTimeline({ tempo_bpm: "120", notes: [] })).toBe(false); // tempo not a number
  });
});

describe("timelineKey", () => {
  it("keys a built-in piece by its id", () => {
    expect(timelineKey("twinkle")).toBe("builtin:twinkle:");
    expect(timelineKey("twinkle", 2)).toBe("builtin:twinkle:2");
  });

  it("keys a library piece by source + id, matching the live path", () => {
    expect(timelineKey({ source: "pdmx", id: "abc" })).toBe("pdmx:abc:");
    expect(timelineKey({ source: "pdmx", id: "abc" }, 0)).toBe("pdmx:abc:0");
  });

  it("treats the soloist (no part) and part 0 as distinct keys", () => {
    expect(timelineKey({ source: "pdmx", id: "abc" })).not.toBe(
      timelineKey({ source: "pdmx", id: "abc" }, 0),
    );
  });
});
