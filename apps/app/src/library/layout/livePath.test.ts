import { describe, expect, it } from "vitest";
import { livePathD } from "./livePath.ts";

describe("livePathD", () => {
  it("scales normalised points into the page box before pathing", () => {
    // A single normalised point at the centre of a 200x400 box is (100, 200) in pixels; toPath
    // emits a zero-length cubic (a dot) whose coordinates must be the SCALED ones.
    const d = livePathD([{ x: 0.5, y: 0.5 }], 200, 400);
    expect(d).toBe("M 100 200 C 100 200 100 200 100 200");
  });

  it("scales x by width and y by height independently on a two-point stroke", () => {
    const d = livePathD(
      [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      100,
      50,
    );
    // Start at the box's top-left, end at its bottom-right (100, 50).
    expect(d.startsWith("M 0 0 C")).toBe(true);
    expect(d.endsWith("100 50")).toBe(true);
  });

  it("returns empty for a degenerate box, never NaN in the path", () => {
    expect(livePathD([{ x: 0.5, y: 0.5 }], 0, 400)).toBe("");
    expect(livePathD([{ x: 0.5, y: 0.5 }], 200, 0)).toBe("");
  });

  it("returns empty for no points", () => {
    expect(livePathD([], 200, 400)).toBe("");
  });
});
