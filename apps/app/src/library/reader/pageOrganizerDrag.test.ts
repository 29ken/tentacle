import { describe, expect, it } from "vitest";
import { ORGANIZER_DRAG, carriedOrigin, edgeScrollStep, type LiftFrame } from "./pageOrganizerDrag.ts";

describe("carriedOrigin", () => {
  const frame: LiftFrame = { left: 100, top: 200, width: 110, height: 146, grabX: 140, grabY: 260 };

  it("starts exactly on the lifted tile — no jump under the finger", () => {
    expect(carriedOrigin(frame, 140, 260)).toEqual({ left: 100, top: 200 });
  });

  it("moves one-for-one with the finger, keeping the grab point", () => {
    expect(carriedOrigin(frame, 190, 230)).toEqual({ left: 150, top: 170 });
    expect(carriedOrigin(frame, 40, 400)).toEqual({ left: 0, top: 340 });
  });
});

describe("edgeScrollStep", () => {
  const top = 100;
  const bottom = 700;
  const { EDGE_PX, MAX_STEP_PX } = ORGANIZER_DRAG;

  it("is still through the middle of the gallery", () => {
    expect(edgeScrollStep(400, top, bottom)).toBe(0);
    expect(edgeScrollStep(top + EDGE_PX, top, bottom)).toBe(0);
    expect(edgeScrollStep(bottom - EDGE_PX, top, bottom)).toBe(0);
  });

  it("scrolls up near the top, down near the bottom", () => {
    expect(edgeScrollStep(top + 10, top, bottom)).toBeLessThan(0);
    expect(edgeScrollStep(bottom - 10, top, bottom)).toBeGreaterThan(0);
  });

  it("ramps from a crawl at the band's inner edge to full speed at the gallery's edge", () => {
    const inner = Math.abs(edgeScrollStep(top + EDGE_PX - 1, top, bottom));
    const mid = Math.abs(edgeScrollStep(top + EDGE_PX / 2, top, bottom));
    const atEdge = Math.abs(edgeScrollStep(top, top, bottom));
    expect(inner).toBeGreaterThan(0);
    expect(inner).toBeLessThan(mid);
    expect(mid).toBeLessThan(atEdge);
    expect(atEdge).toBe(MAX_STEP_PX);
  });

  it("holds full speed when the finger leaves the gallery entirely", () => {
    expect(edgeScrollStep(top - 200, top, bottom)).toBe(-MAX_STEP_PX);
    expect(edgeScrollStep(bottom + 200, top, bottom)).toBe(MAX_STEP_PX);
  });

  it("never auto-scrolls a gallery too short for two edge bands", () => {
    expect(edgeScrollStep(top + 5, top, top + EDGE_PX * 2)).toBe(0);
    expect(edgeScrollStep(top + 5, top, top + 40)).toBe(0);
  });
});
