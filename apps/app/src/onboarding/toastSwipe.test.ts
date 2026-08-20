import { describe, expect, it } from "vitest";
import {
  beginToastSwipe,
  endToastSwipe,
  moveToastSwipe,
  TOAST_SWIPE,
  type ToastSwipeState,
} from "./toastSwipe.ts";

/** Drag from y0 through each sample, one every `stepMs`. */
function drag(y0: number, ys: number[], stepMs = 16): ToastSwipeState {
  let s = beginToastSwipe(y0, 1000);
  ys.forEach((y, i) => {
    s = moveToastSwipe(s, y, 1000 + (i + 1) * stepMs);
  });
  return s;
}

describe("moveToastSwipe", () => {
  it("follows an upward pull and ignores a downward one", () => {
    expect(drag(100, [80]).pull).toBe(20);
    expect(drag(100, [130]).pull).toBe(0); // the banner never drags down
  });

  it("remembers the peak even after the finger comes back down", () => {
    const s = drag(100, [60, 70, 85]);
    expect(s.peak).toBe(40);
    expect(s.pull).toBe(15); // what it's translated by right now
  });

  it("only counts as moved past the tap slop", () => {
    expect(drag(100, [100 - TOAST_SWIPE.tapSlop]).moved).toBe(false);
    expect(drag(100, [100 - TOAST_SWIPE.tapSlop - 1]).moved).toBe(true);
  });
});

describe("endToastSwipe", () => {
  it("dismisses a plain drag past the threshold", () => {
    expect(endToastSwipe(drag(100, [90, 80, 70]))).toBe("dismiss");
  });

  it("snaps back a drag that never got there", () => {
    expect(endToastSwipe(drag(100, [96, 92, 90], 60))).toBe("snap");
  });

  it("keeps a tap a tap", () => {
    const s = drag(100, [98, 99], 40); // a couple of px of finger jitter
    expect(s.moved).toBe(false);
    expect(endToastSwipe(s)).toBe("snap");
  });

  /* The regressions. Each of these was a swipe the player made and the banner
     ignored, which is what made it take two or three tries. */

  it("dismisses on a short fast flick — 50px of runway invites one", () => {
    const s = drag(100, [92, 82], 8); // 18px in 16ms: nobody means that as a tap
    expect(s.peak).toBeLessThan(TOAST_SWIPE.dismissPx);
    expect(endToastSwipe(s)).toBe("dismiss");
  });

  it("does NOT flick-dismiss the same travel made slowly", () => {
    expect(endToastSwipe(drag(100, [92, 82], 120))).toBe("snap");
  });

  it("dismisses a swipe whose finger arced back down before lifting", () => {
    // Cleared 40px, then drifted to 22 as it lifted. Judged on the last
    // sample this snapped back; judged on the peak it's the swipe it was.
    expect(endToastSwipe(drag(100, [80, 60, 70, 78], 16))).toBe("dismiss");
  });

  it("dismisses when a flick is followed by a rest on the banner", () => {
    let s = drag(100, [84], 10); // 16px in 10ms — a flick
    s = moveToastSwipe(s, 84, 1600); // ...then the finger just sits there
    expect(endToastSwipe(s)).toBe("dismiss"); // time-to-peak, not time-to-lift
  });

  it("survives samples that share a millisecond", () => {
    const s = drag(100, [70], 0); // 30px, no elapsed time at all
    expect(endToastSwipe(s)).toBe("dismiss");
  });

  it("is the same verdict for a cancel as for a lift", () => {
    // The finger crossing the top edge of the screen arrives as touchcancel;
    // both end events run this, so the same drag decides the same way.
    const s = drag(100, [70, 40, 10]);
    expect(endToastSwipe(s)).toBe("dismiss");
  });
});
