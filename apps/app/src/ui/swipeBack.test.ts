import { describe, expect, it } from "vitest";
import { beginSwipe, moveSwipe, SWIPE_BACK } from "./swipeBack.ts";

describe("beginSwipe", () => {
  it("arms only for touches starting at the left edge", () => {
    expect(beginSwipe(10, 300)).toEqual({ x0: 10, y0: 300 });
    expect(beginSwipe(SWIPE_BACK.edgePx, 300)).not.toBeNull();
    expect(beginSwipe(SWIPE_BACK.edgePx + 1, 300)).toBeNull();
    expect(beginSwipe(200, 300)).toBeNull(); // mid-screen — e.g. the note strip
  });
});

describe("moveSwipe", () => {
  const s = { x0: 10, y0: 300 };

  it("fires back once the drag travels far enough rightward", () => {
    expect(moveSwipe(s, 10 + SWIPE_BACK.minDx, 300)).toBe("back");
    expect(moveSwipe(s, 10 + SWIPE_BACK.minDx, 320)).toBe("back"); // slight drift ok
  });

  it("tracks while under the threshold", () => {
    expect(moveSwipe(s, 40, 302)).toBe("track");
  });

  it("cancels a leftward drag", () => {
    expect(moveSwipe(s, s.x0 - 11, 300)).toBe("cancel");
  });

  it("cancels a predominantly vertical drag (scrolling)", () => {
    expect(moveSwipe(s, 20, 380)).toBe("cancel");
  });

  it("never fires back on a steep diagonal", () => {
    // Far enough right, but the vertical drift outweighs maxDyRatio.
    const dx = SWIPE_BACK.minDx;
    const verdict = moveSwipe(s, 10 + dx, 300 + dx * SWIPE_BACK.maxDyRatio + 20);
    expect(verdict).not.toBe("back");
  });
});
