import { describe, expect, it } from "vitest";
import { edgeDirection, type EdgeBox } from "./edgeTurn.ts";

// A phone-ish viewport, 60px edge bands.
const BOX: EdgeBox = { left: 0, right: 390, top: 0, bottom: 800 };
const E = 60;

describe("edgeDirection", () => {
  it("pages ←→ in a horizontal reader (and ignores the top/bottom edges)", () => {
    expect(edgeDirection(10, 400, BOX, true, E)).toBe(-1); // left band → previous
    expect(edgeDirection(380, 400, BOX, true, E)).toBe(1); // right band → next
    expect(edgeDirection(195, 5, BOX, true, E)).toBe(0); // top edge is NOT a page edge here
    expect(edgeDirection(195, 795, BOX, true, E)).toBe(0);
  });

  it("pages ↕ in a vertical reader (and ignores the left/right edges)", () => {
    expect(edgeDirection(195, 5, BOX, false, E)).toBe(-1); // top band → previous
    expect(edgeDirection(195, 795, BOX, false, E)).toBe(1); // bottom band → next
    expect(edgeDirection(5, 400, BOX, false, E)).toBe(0); // left edge is NOT a page edge here
    expect(edgeDirection(385, 400, BOX, false, E)).toBe(0);
  });

  it("is inert in the middle — dragging across the sheet must not turn pages", () => {
    expect(edgeDirection(195, 400, BOX, true, E)).toBe(0);
    expect(edgeDirection(195, 400, BOX, false, E)).toBe(0);
  });

  it("triggers exactly at the band boundary, not a pixel later", () => {
    expect(edgeDirection(60, 400, BOX, true, E)).toBe(-1); // left + 60
    expect(edgeDirection(61, 400, BOX, true, E)).toBe(0);
    expect(edgeDirection(330, 400, BOX, true, E)).toBe(1); // right - 60
    expect(edgeDirection(329, 400, BOX, true, E)).toBe(0);
  });

  it("respects a non-zero origin (the reader is inset by the safe area)", () => {
    const inset: EdgeBox = { left: 100, right: 500, top: 50, bottom: 850 };
    expect(edgeDirection(110, 400, inset, true, E)).toBe(-1);
    expect(edgeDirection(90, 400, inset, true, E)).toBe(-1); // outside, still "past" the edge
    expect(edgeDirection(300, 400, inset, true, E)).toBe(0);
  });
});
