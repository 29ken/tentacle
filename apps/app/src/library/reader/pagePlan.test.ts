import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPlan,
  composeCrop,
  cropFitScale,
  cropRenderBox,
  composePlans,
  identityPlan,
  isIdentityPlan,
  parsePlan,
  planFor,
  planKey,
  planSignature,
  remapBookmarks,
  savePlan,
  storedPlanPages,
  copyPlan,
  type PlanPage,
} from "./pagePlan.ts";

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  // vitest runs in node here (no jsdom) — a minimal localStorage is all this module touches.
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});

describe("identityPlan / isIdentityPlan", () => {
  it("shows the file exactly as it is", () => {
    expect(identityPlan(3)).toEqual([{ src: 1 }, { src: 2 }, { src: 3 }]);
    expect(isIdentityPlan(identityPlan(3), 3)).toBe(true);
  });

  it("is not the identity once a page moves, repeats, goes, is cropped or is cleaned", () => {
    expect(isIdentityPlan([{ src: 2 }, { src: 1 }], 2)).toBe(false);
    expect(isIdentityPlan([{ src: 1 }, { src: 1 }], 2)).toBe(false);
    expect(isIdentityPlan([{ src: 1 }], 2)).toBe(false);
    expect(isIdentityPlan([{ src: 1, crop: { x: 0, y: 0, w: 0.5, h: 1 } }], 1)).toBe(false);
    expect(isIdentityPlan([{ src: 1, marks: false }], 1)).toBe(false);
    // A crop that keeps the whole page is not a crop.
    expect(isIdentityPlan([{ src: 1, crop: { x: 0, y: 0, w: 1, h: 1 } }], 1)).toBe(true);
  });
});

describe("composeCrop", () => {
  it("resolves a crop of a crop against the ORIGINAL page", () => {
    // Keep the middle half, then the middle half of that: an eighth-to-five-eighths band.
    const outer = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    const inner = { x: 0.5, y: 0, w: 0.5, h: 1 };
    expect(composeCrop(outer, inner)).toEqual({ x: 0.5, y: 0.25, w: 0.25, h: 0.5 });
  });

  it("passes either side through when the other keeps the whole page", () => {
    const c = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
    expect(composeCrop(undefined, c)).toEqual(c);
    expect(composeCrop(c, undefined)).toEqual(c);
    expect(composeCrop(undefined, undefined)).toBeUndefined();
    expect(composeCrop({ x: 0, y: 0, w: 1, h: 1 }, undefined)).toBeUndefined();
  });

  it("never leaves the original page, however deep the nesting", () => {
    let crop = composeCrop(undefined, { x: 0.2, y: 0.2, w: 0.6, h: 0.6 });
    for (let i = 0; i < 5; i++) crop = composeCrop(crop, { x: 0.3, y: 0.3, w: 0.5, h: 0.5 });
    const c = crop as { x: number; y: number; w: number; h: number };
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.y).toBeGreaterThanOrEqual(0);
    expect(c.x + c.w).toBeLessThanOrEqual(1);
    expect(c.y + c.h).toBeLessThanOrEqual(1);
  });
});

describe("composePlans", () => {
  const base: PlanPage[] = [{ src: 5 }, { src: 2 }, { src: 9 }];

  it("resolves the new arrangement's DISPLAY pages through the one in force", () => {
    // "show me page 3, then page 1" — of what is on screen, i.e. source 9 then source 5.
    expect(composePlans(base, [{ src: 3 }, { src: 1 }])).toEqual([{ src: 9 }, { src: 5 }]);
  });

  it("keeps repeats and drops what the new arrangement left out", () => {
    expect(composePlans(base, [{ src: 2 }, { src: 2 }])).toEqual([{ src: 2 }, { src: 2 }]);
  });

  it("composes crops rather than stacking them", () => {
    const cropped: PlanPage[] = [{ src: 4, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }];
    expect(composePlans(cropped, [{ src: 1, crop: { x: 0.5, y: 0, w: 0.5, h: 1 } }])).toEqual([
      { src: 4, crop: { x: 0.5, y: 0.25, w: 0.25, h: 0.5 } },
    ]);
  });

  it("keeps a cleaned page clean when it is moved, and can clean a page later", () => {
    expect(composePlans([{ src: 1, marks: false }], [{ src: 1 }])).toEqual([{ src: 1, marks: false }]);
    expect(composePlans([{ src: 1 }], [{ src: 1, marks: false }])).toEqual([{ src: 1, marks: false }]);
  });

  it("ignores an entry naming a display page that no longer exists", () => {
    expect(composePlans(base, [{ src: 9 }, { src: 1 }])).toEqual([{ src: 5 }]);
  });
});

describe("planSignature", () => {
  it("differs for a different order, a repeat, a crop or a cleaned page", () => {
    const sig = (p: PlanPage[]) => planSignature(p);
    const a = sig([{ src: 1 }, { src: 2 }]);
    expect(sig([{ src: 2 }, { src: 1 }])).not.toBe(a);
    expect(sig([{ src: 1 }, { src: 1 }])).not.toBe(a);
    expect(sig([{ src: 1 }, { src: 2, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } }])).not.toBe(a);
    expect(sig([{ src: 1 }, { src: 2, marks: false }])).not.toBe(a);
  });

  it("is stable for the same plan, and carries the page count up front", () => {
    const p: PlanPage[] = [{ src: 3, crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 } }, { src: 1 }];
    expect(planSignature(p)).toBe(planSignature(p.map((x) => ({ ...x }))));
    expect(planSignature(p).startsWith("2-")).toBe(true);
  });
});

describe("remapBookmarks", () => {
  const before: PlanPage[] = [{ src: 1 }, { src: 2 }, { src: 3 }, { src: 4 }];

  it("follows the page it was put on through a reorder", () => {
    // 4, 3, 2, 1 — a bookmark on display 2 (source 2) is now display 3.
    const after: PlanPage[] = [{ src: 4 }, { src: 3 }, { src: 2 }, { src: 1 }];
    expect(remapBookmarks(before, after, [1, 2])).toEqual([3, 4]);
  });

  it("drops a bookmark whose page was deleted", () => {
    expect(remapBookmarks(before, [{ src: 1 }, { src: 4 }], [2, 3, 4])).toEqual([2]);
  });

  it("lands on the FIRST copy of a duplicated page, and never lists one twice", () => {
    const after: PlanPage[] = [{ src: 2 }, { src: 2 }, { src: 1 }];
    expect(remapBookmarks(before, after, [2])).toEqual([1]);
    // Two bookmarks that resolve to the same page collapse rather than doubling up.
    expect(remapBookmarks([{ src: 7 }, { src: 7 }], [{ src: 7 }], [1, 2])).toEqual([1]);
  });

  it("ignores a bookmark outside the arrangement it came from", () => {
    expect(remapBookmarks(before, before, [9])).toEqual([]);
  });
});

describe("cropFitScale / cropRenderBox", () => {
  const MAX = 12_000_000;

  it("fits an uncropped page to the target width", () => {
    const s = cropFitScale(600, 800, undefined, 1200, MAX);
    expect(s).toBeCloseTo(2);
    expect(cropRenderBox(600, 800, undefined, s)).toEqual({ offsetX: 0, offsetY: 0, width: 1200, height: 1600 });
  });

  it("fits the KEPT width, so a trimmed page is not rendered soft", () => {
    const crop = { x: 0.25, y: 0.1, w: 0.5, h: 0.8 };
    const s = cropFitScale(600, 800, crop, 1200, MAX);
    // The kept width is 300 page units, so 1200 device px means scale 4 — not 2.
    expect(s).toBeCloseTo(4);
    const box = cropRenderBox(600, 800, crop, s);
    expect(box.width).toBe(1200);
    expect(box.height).toBe(Math.ceil(800 * 0.8 * 4));
    // The page is pushed up and left by the crop's origin, in OUTPUT pixels.
    expect(box.offsetX).toBeCloseTo(-0.25 * 600 * 4);
    expect(box.offsetY).toBeCloseTo(-0.1 * 800 * 4);
  });

  it("backs off the scale rather than exceeding the canvas budget", () => {
    const s = cropFitScale(600, 800, undefined, 40_000, 1_000_000);
    const box = cropRenderBox(600, 800, undefined, s);
    expect(box.width * box.height).toBeLessThanOrEqual(1_000_000 * 1.01);
  });

  it("never returns an empty canvas for a sliver of a page", () => {
    const box = cropRenderBox(600, 800, { x: 0, y: 0, w: 0.0001, h: 0.0001 }, 0.001);
    expect(box.width).toBeGreaterThanOrEqual(1);
    expect(box.height).toBeGreaterThanOrEqual(1);
  });

  it("survives a degenerate page rather than emitting NaN", () => {
    expect(cropFitScale(0, 0, undefined, 1200, MAX)).toBe(1);
    expect(cropFitScale(600, 800, undefined, 0, MAX)).toBe(1);
  });
});

describe("storage", () => {
  it("round-trips an arrangement", () => {
    const pages: PlanPage[] = [{ src: 3 }, { src: 1, crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } }, { src: 1, marks: false }];
    savePlan("hash", pages, 3);
    expect(planFor("hash", 3)).toEqual(pages);
  });

  it("stores NOTHING for an arrangement that shows the file as it is, and clears an old one", () => {
    savePlan("hash", [{ src: 2 }, { src: 1 }], 2);
    expect(store.has(planKey("hash"))).toBe(true);
    savePlan("hash", identityPlan(2), 2);
    expect(store.has(planKey("hash"))).toBe(false);
    expect(planFor("hash", 2)).toBeNull();
  });

  it("refuses a plan that names a page the file does not have", () => {
    savePlan("hash", [{ src: 9 }], 12);
    // The same stored plan against a file that has since become shorter: dropped WHOLE.
    expect(planFor("hash", 12)).toEqual([{ src: 9 }]);
    expect(planFor("hash", 3)).toBeNull();
  });

  it("reads garbage as no plan rather than throwing", () => {
    expect(parsePlan(null)).toBeNull();
    expect(parsePlan("not json")).toBeNull();
    expect(parsePlan(JSON.stringify({ pages: [] }))).toBeNull();
    expect(parsePlan(JSON.stringify({ pages: [{ src: 0 }] }))).toBeNull();
    expect(parsePlan(JSON.stringify({ pages: [{ src: 1.5 }] }))).toBeNull();
    expect(parsePlan(JSON.stringify({ pages: [{ src: "2" }] }))).toBeNull();
  });

  it("drops a nonsense crop but keeps the page it was on", () => {
    const raw = JSON.stringify({ pages: [{ src: 1, crop: { x: NaN, y: 0, w: 1, h: 1 } }], at: 5 });
    expect(parsePlan(raw)).toEqual({ pages: [{ src: 1 }], at: 5 });
  });

  it("reports a stored arrangement without needing the file", () => {
    expect(storedPlanPages("hash")).toBeNull();
    savePlan("hash", [{ src: 2 }, { src: 1 }], 2);
    expect(storedPlanPages("hash")).toEqual([{ src: 2 }, { src: 1 }]);
  });

  it("carries an arrangement onto a copy, and copies nothing when there is none", () => {
    copyPlan("hash", "copy");
    expect(storedPlanPages("copy")).toBeNull();
    savePlan("hash", [{ src: 3 }, { src: 1 }], 3);
    copyPlan("hash", "copy");
    expect(storedPlanPages("copy")).toEqual([{ src: 3 }, { src: 1 }]);
    // The copy is its own from then on.
    savePlan("hash", identityPlan(3), 3);
    expect(storedPlanPages("copy")).toEqual([{ src: 3 }, { src: 1 }]);
  });

  it("clears on request", () => {
    savePlan("hash", [{ src: 2 }, { src: 1 }], 2);
    clearPlan("hash");
    expect(planFor("hash", 2)).toBeNull();
  });
});
