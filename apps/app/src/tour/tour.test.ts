import { afterEach, describe, expect, it, vi } from "vitest";
import {
  anchorsResolved,
  isTourSeen,
  markTourSeen,
  placeCard,
  spotlightBox,
  spotRadius,
  TOUR_STEPS,
  visibleSteps,
  type TourStep,
} from "./tour.ts";

const VP = { width: 390, height: 844 }; // phone-ish viewport

/** The data-tour attributes the home screen + bottom nav actually render. */
const ANCHORS = new Set([
  "play",
  "widgets",
  "settings",
  "tuner",
  "metronome",
  "notifications",
  "nav-home",
  "nav-community",
  "nav-karaoke",
  "nav-library",
  "nav-account",
]);

describe("TOUR_STEPS", () => {
  it("has unique ids and copy on every step", () => {
    const ids = TOUR_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of TOUR_STEPS) {
      expect(s.title.length).toBeGreaterThan(0);
      expect(s.body.length).toBeGreaterThan(0);
    }
  });

  it("opens with a centered (target-less) step", () => {
    expect(TOUR_STEPS[0].target).toBeNull();
  });

  it("only points at anchors the home screen defines", () => {
    for (const s of TOUR_STEPS) {
      if (s.target !== null) expect(ANCHORS.has(s.target), s.target).toBe(true);
    }
  });

  // The bug this tour had: steps that described a feature while spotlighting
  // nothing (or the nav button next to it). Every step that names a feature
  // must own an anchor.
  it("anchors every step except the opening welcome", () => {
    for (const s of TOUR_STEPS.slice(1)) {
      expect(s.target, `step "${s.id}" must point at what it describes`).not.toBeNull();
    }
  });

  it("points each step at a distinct feature", () => {
    const targets = TOUR_STEPS.map((s) => s.target).filter((t): t is string => t !== null);
    expect(new Set(targets).size).toBe(targets.length);
  });
});

describe("visibleSteps", () => {
  const steps: TourStep[] = [
    { id: "a", target: null, title: "t", body: "b" },
    { id: "b", target: "here", title: "t", body: "b" },
    { id: "c", target: "gone", title: "t", body: "b" },
  ];
  const exists = (t: string) => t === "here";

  it("drops steps whose anchor is not on screen", () => {
    expect(visibleSteps(steps, exists).map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("always keeps target-less steps", () => {
    expect(visibleSteps(steps, () => false).map((s) => s.id)).toEqual(["a"]);
  });

  it("keeps the welcome step even on a bare screen (never returns empty)", () => {
    expect(visibleSteps(TOUR_STEPS, () => false).length).toBeGreaterThan(0);
  });

  it("shows the whole tour when every anchor is present", () => {
    expect(visibleSteps(TOUR_STEPS, () => true)).toHaveLength(TOUR_STEPS.length);
  });
});

describe("anchorsResolved", () => {
  // The shipped bug: replaying from Settings ran the filter before React had
  // committed the home screen, so nothing matched and the tour collapsed to a
  // lone welcome card. A bare screen means "not ready yet", not "one step".
  it("rejects a bare screen so the caller waits instead of showing one step", () => {
    const bare = visibleSteps(TOUR_STEPS, () => false);
    expect(bare).toHaveLength(1);
    expect(anchorsResolved(bare)).toBe(false);
  });

  it("accepts as soon as a single anchored step survives", () => {
    const partial = visibleSteps(TOUR_STEPS, (t) => t === "widgets");
    expect(anchorsResolved(partial)).toBe(true);
  });

  it("accepts the fully rendered home screen", () => {
    expect(anchorsResolved(visibleSteps(TOUR_STEPS, (t) => ANCHORS.has(t)))).toBe(true);
  });

  // Every anchor the tour names is rendered unconditionally by the home screen
  // or the bottom nav, so a mounted home screen yields the whole tour.
  it("yields every step once the home screen is up", () => {
    expect(visibleSteps(TOUR_STEPS, (t) => ANCHORS.has(t))).toHaveLength(TOUR_STEPS.length);
  });
});

describe("spotRadius", () => {
  it("grows a rounded rect by the pad so the ring stays concentric", () => {
    expect(spotRadius("12px", 8, { width: 200, height: 80 })).toBe("20px");
  });

  it("keeps a circular button circular", () => {
    // A 40x40 button at --shape-full resolves to a big px radius; the spot is
    // 56x56 after padding, so its radius must be 28 — not 20 — to stay round.
    expect(spotRadius("999px", 8, { width: 40, height: 40 })).toBe("28px");
  });

  it("treats a 50% radius as a pill too", () => {
    expect(spotRadius("50%", 8, { width: 40, height: 40 })).toBe("28px");
  });

  it("scales a sub-pill percentage off the short side", () => {
    // 10% of the 80px short side = 8px, +8 pad.
    expect(spotRadius("10%", 8, { width: 200, height: 80 })).toBe("16px");
  });

  it("keeps square corners square", () => {
    expect(spotRadius("0px", 8, { width: 100, height: 40 })).toBe("0px");
  });

  it("defers to the stylesheet when the value is not parseable", () => {
    expect(spotRadius("", 8, { width: 40, height: 40 })).toBeNull();
    expect(spotRadius("auto", 8, { width: 40, height: 40 })).toBeNull();
  });
});

describe("spotlightBox", () => {
  it("grows the target by the pad on all sides", () => {
    const b = spotlightBox({ top: 100, left: 50, width: 200, height: 80 }, 8, VP);
    expect(b).toEqual({ top: 92, left: 42, width: 216, height: 96 });
  });

  it("clamps to the viewport edges", () => {
    const b = spotlightBox({ top: 2, left: 380, width: 40, height: 850 }, 8, VP);
    expect(b.top).toBe(0);
    expect(b.left).toBe(372);
    expect(b.left + b.width).toBe(VP.width);
    expect(b.top + b.height).toBe(VP.height);
  });
});

describe("placeCard", () => {
  const card = { width: 340, height: 180 };

  it("centers when there is no spotlight", () => {
    const p = placeCard(null, card, VP);
    expect(p).toEqual({ top: Math.round((844 - 180) / 2), left: Math.round((390 - 340) / 2) });
  });

  it("never centers above the margin (card taller than the viewport)", () => {
    const p = placeCard(null, { width: 340, height: 2000 }, VP);
    expect(p.top).toBe(16);
  });

  it("sits below the spotlight when there is room", () => {
    const spot = { top: 100, left: 20, width: 350, height: 80 };
    const p = placeCard(spot, card, VP);
    expect(p.top).toBe(100 + 80 + 12);
  });

  it("flips above when below would overflow", () => {
    const spot = { top: 700, left: 20, width: 350, height: 80 };
    const p = placeCard(spot, card, VP);
    expect(p.top).toBe(700 - 12 - 180);
  });

  it("never goes above the top margin even when neither side fits", () => {
    const spot = { top: 10, left: 0, width: 390, height: 820 };
    const p = placeCard(spot, card, VP);
    expect(p.top).toBe(16);
  });

  it("centers horizontally on the spotlight, clamped to the margins", () => {
    // A small target at the right edge (the Settings gear).
    const spot = { top: 14, left: 330, width: 44, height: 44 };
    const p = placeCard(spot, card, VP);
    expect(p.left).toBe(390 - 16 - 340); // clamped to the right margin
    // A wide target centers the card on it.
    const wide = placeCard({ top: 100, left: 20, width: 350, height: 80 }, { width: 200, height: 100 }, VP);
    expect(wide.left).toBe(Math.round(20 + 350 / 2 - 100));
  });
});

describe("seen flag", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubStorage() {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    });
    return store;
  }

  it("is unseen on a fresh install and seen after marking", () => {
    stubStorage();
    expect(isTourSeen()).toBe(false);
    markTourSeen();
    expect(isTourSeen()).toBe(true);
  });

  it("reports seen when storage is unusable (never nag every launch)", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(isTourSeen()).toBe(true);
    expect(() => markTourSeen()).not.toThrow();
  });

  it("reports seen when storage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(isTourSeen()).toBe(true);
    expect(() => markTourSeen()).not.toThrow();
  });
});
