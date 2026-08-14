/**
 * The two claims the dock geometry makes.
 *
 * `nearestDockSide`: wherever the finger lets go, the bar lands where the finger was — the
 * corner it was dropped into if it was near two edges at once, otherwise the single edge it
 * was nearest, with no dead zones and no edge favoured except on an exact tie.
 *
 * `dockTouchIntent`: the bar moves the instant the finger does, and only a bar that is
 * genuinely a scrolling strip may read a drag along its own axis as a scroll instead.
 *
 * Exercised on a portrait-iPad-sized viewport because that is the shape the tool bar actually
 * lives in, plus the degenerate centre/corner points where a biased implementation would give
 * itself away.
 */
import { describe, it, expect } from "vitest";
import { DOCK_SIDES, cornerZonePx, dockTouchIntent, isCorner, nearestDockSide } from "./dockDrag.ts";

const W = 834;
const H = 1194;
const ZONE = cornerZonePx(W, H);

describe("nearestDockSide", () => {
  it("docks to the edge the release point is nearest", () => {
    expect(nearestDockSide(W / 2, H - 20, W, H)).toBe("bottom");
    expect(nearestDockSide(W / 2, 20, W, H)).toBe("top");
    expect(nearestDockSide(20, H / 2, W, H)).toBe("left");
    expect(nearestDockSide(W - 20, H / 2, W, H)).toBe("right");
  });

  it("parks in the corner when the release is near two edges at once", () => {
    expect(nearestDockSide(30, 40, W, H)).toBe("topLeft");
    expect(nearestDockSide(W - 30, 40, W, H)).toBe("topRight");
    expect(nearestDockSide(30, H - 40, W, H)).toBe("bottomLeft");
    expect(nearestDockSide(W - 30, H - 40, W, H)).toBe("bottomRight");
  });

  it("keeps a drag along one edge on that edge", () => {
    // Hard against the left edge but well down the page: an edge dock, not a park — sliding
    // the bar along an edge must never fling it into a corner it was only passing.
    expect(nearestDockSide(20, ZONE + 1, W, H)).toBe("left");
    expect(nearestDockSide(20, H / 2, W, H)).toBe("left");
    expect(nearestDockSide(W / 2, 20, W, H)).toBe("top");
  });

  it("switches from edge to corner exactly at the zone boundary", () => {
    expect(nearestDockSide(20, ZONE, W, H)).toBe("topLeft");
    expect(nearestDockSide(20, ZONE + 1, W, H)).toBe("left");
  });

  it("breaks the dead-centre tie to bottom, the bar's home", () => {
    // Centre of a square viewport: all four edge distances equal, and far from any corner.
    expect(nearestDockSide(500, 500, 1000, 1000)).toBe("bottom");
  });

  it("returns a valid dock everywhere in the viewport", () => {
    for (let x = 0; x <= W; x += 139) {
      for (let y = 0; y <= H; y += 199) {
        expect(DOCK_SIDES).toContain(nearestDockSide(x, y, W, H));
      }
    }
  });

  it("leaves a usable edge on a phone-sized viewport", () => {
    // The corner zone scales down, so the middle of a 390-wide screen is still edge, not corner.
    expect(isCorner(nearestDockSide(195, 844 / 2, 390, 844))).toBe(false);
    expect(nearestDockSide(20, 20, 390, 844)).toBe("topLeft");
  });
});

describe("dockTouchIntent", () => {
  const bar = { scrollable: false, vertical: false };
  const strip = { scrollable: true, vertical: false };

  it("waits while the touch is still within tap slop", () => {
    expect(dockTouchIntent(2, 2, bar)).toBe("wait");
    expect(dockTouchIntent(2, 2, strip)).toBe("wait");
  });

  it("lifts a bar with nothing to scroll, whichever way the finger goes", () => {
    expect(dockTouchIntent(40, 0, bar)).toBe("lift");
    expect(dockTouchIntent(-40, 0, bar)).toBe("lift");
    expect(dockTouchIntent(0, 40, bar)).toBe("lift");
    expect(dockTouchIntent(0, -40, bar)).toBe("lift");
  });

  it("lets an overflowing strip scroll along its own axis", () => {
    expect(dockTouchIntent(40, 5, strip)).toBe("scroll");
    expect(dockTouchIntent(-40, 5, strip)).toBe("scroll");
    expect(dockTouchIntent(5, 40, { scrollable: true, vertical: true })).toBe("scroll");
  });

  it("lifts an overflowing strip when the drag leaves its axis", () => {
    expect(dockTouchIntent(5, 40, strip)).toBe("lift");
    expect(dockTouchIntent(40, 5, { scrollable: true, vertical: true })).toBe("lift");
  });
});
