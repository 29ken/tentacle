import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isTourSeen,
  markTourSeen,
  placeCard,
  spotlightBox,
  TOUR_STEPS,
} from "./tour.ts";

const VP = { width: 390, height: 844 }; // phone-ish viewport

describe("TOUR_STEPS", () => {
  it("has unique ids and copy on every step", () => {
    const ids = TOUR_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of TOUR_STEPS) {
      expect(s.title.length).toBeGreaterThan(0);
      expect(s.body.length).toBeGreaterThan(0);
    }
  });

  it("opens and closes with centered (target-less) steps", () => {
    expect(TOUR_STEPS[0].target).toBeNull();
    expect(TOUR_STEPS[TOUR_STEPS.length - 1].target).toBeNull();
  });

  it("only points at anchors the home screen defines", () => {
    // The data-tour attributes App.tsx renders on the home screen.
    const anchors = new Set([
      "widgets",
      "settings",
      "tuner",
      "metronome",
      "card-scales",
      "card-score",
      "card-pro",
      "card-library",
      "card-quests",
      "card-history",
      "card-community",
      "card-omr",
    ]);
    for (const s of TOUR_STEPS) {
      if (s.target !== null) expect(anchors.has(s.target), s.target).toBe(true);
    }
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
