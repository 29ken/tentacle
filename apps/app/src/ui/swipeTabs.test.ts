import { describe, expect, it } from "vitest";
import { beginSwipe, moveSwipe, SWIPE_TABS } from "./swipeTabs.ts";

describe("moveSwipe (tab paging)", () => {
  const s = beginSwipe(200, 300);

  it("swipes right (toward the next tab) once the drag travels far enough", () => {
    expect(moveSwipe(s, 200 + SWIPE_TABS.minDx, 300)).toBe("right");
    expect(moveSwipe(s, 200 + SWIPE_TABS.minDx, 320)).toBe("right"); // slight drift ok
  });

  it("swipes left (toward the previous tab) on a leftward drag", () => {
    expect(moveSwipe(s, 200 - SWIPE_TABS.minDx, 300)).toBe("left");
  });

  it("tracks while under the threshold", () => {
    expect(moveSwipe(s, 230, 304)).toBe("track");
    expect(moveSwipe(s, 170, 304)).toBe("track");
  });

  it("cancels a predominantly vertical drag (scrolling)", () => {
    expect(moveSwipe(s, 210, 380)).toBe("cancel");
  });

  it("never pages on a steep diagonal", () => {
    // Far enough sideways, but the vertical drift outweighs maxDyRatio.
    const dx = SWIPE_TABS.minDx;
    const verdict = moveSwipe(s, 200 + dx, 300 + dx * SWIPE_TABS.maxDyRatio + 20);
    expect(verdict).not.toBe("right");
    expect(verdict).not.toBe("left");
  });
});
