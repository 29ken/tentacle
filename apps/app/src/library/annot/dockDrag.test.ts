/**
 * The one claim `nearestDockSide` makes: wherever the finger lets go, the bar docks at
 * the edge the finger is closest to — no dead zones, no edge favoured over another
 * except on an exact tie. Exercised on a portrait-iPad-sized viewport because that is
 * the shape the tool bar actually lives in, plus the degenerate centre/corner points
 * where a biased implementation would give itself away.
 */
import { describe, it, expect } from "vitest";
import { DOCK_SIDES, nearestDockSide } from "./dockDrag.ts";

const W = 834;
const H = 1194;

describe("nearestDockSide", () => {
  it("docks to the edge the release point is nearest", () => {
    expect(nearestDockSide(W / 2, H - 20, W, H)).toBe("bottom");
    expect(nearestDockSide(W / 2, 20, W, H)).toBe("top");
    expect(nearestDockSide(20, H / 2, W, H)).toBe("left");
    expect(nearestDockSide(W - 20, H / 2, W, H)).toBe("right");
  });

  it("resolves corners to the genuinely closer edge", () => {
    // 30px off the left, 80px off the top: left wins.
    expect(nearestDockSide(30, 80, W, H)).toBe("left");
    // 80px off the right, 30px off the bottom: bottom wins.
    expect(nearestDockSide(W - 80, H - 30, W, H)).toBe("bottom");
  });

  it("breaks the dead-centre tie to bottom, the bar's home", () => {
    // Centre of a square viewport: all four distances equal.
    expect(nearestDockSide(500, 500, 1000, 1000)).toBe("bottom");
  });

  it("returns a valid side everywhere in the viewport", () => {
    for (let x = 0; x <= W; x += 139) {
      for (let y = 0; y <= H; y += 199) {
        expect(DOCK_SIDES).toContain(nearestDockSide(x, y, W, H));
      }
    }
  });
});
