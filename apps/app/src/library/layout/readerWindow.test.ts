import { describe, expect, it } from "vitest";
import {
  rasterCap,
  RASTER_BUDGET_PX,
  RASTER_CACHE_MIN,
  budgetedPages,
  canvasesAffordable,
  diskRestoreTargets,
  diskRestoreWindow,
  prerenderOrder,
  isNear,
  KEEP_WINDOW,
  layoutSignature,
  LIVE_CANVAS_BUDGET_PX,
  pagesToRender,
  PLACEHOLDER_BUDGET_PX,
  PLACEHOLDER_SCALE,
  PLACEHOLDER_WINDOW,
  imgAttachTargets,
  placeholderPx,
  RASTER_CACHE_CAP,
  renderPlan,
  residentAction,
  stalePages,
  sweepAction,
  touchRaster,
} from "./readerWindow.ts";

describe("isNear", () => {
  it("keeps pages within the window and drops the rest", () => {
    expect(isNear(5, 5, 2)).toBe(true);
    expect(isNear(3, 5, 2)).toBe(true);
    expect(isNear(7, 5, 2)).toBe(true);
    expect(isNear(2, 5, 2)).toBe(false);
    expect(isNear(8, 5, 2)).toBe(false);
  });
});

describe("pagesToRender", () => {
  it("returns the window around the current page, nearest first", () => {
    expect(pagesToRender(5, 20, 2)).toEqual([5, 4, 6, 3, 7]);
  });

  it("clamps to the document at the front", () => {
    expect(pagesToRender(1, 20, 2)).toEqual([1, 2, 3]);
  });

  it("clamps to the document at the back", () => {
    expect(pagesToRender(20, 20, 2)).toEqual([20, 19, 18]);
  });

  it("clamps an out-of-range current page rather than indexing off the ends", () => {
    expect(pagesToRender(0, 3, 2)).toEqual([1, 2, 3]);
    expect(pagesToRender(99, 3, 2)).toEqual([3, 2, 1]);
  });

  it("is empty for an unloaded document", () => {
    expect(pagesToRender(1, 0, 2)).toEqual([]);
  });

  it("respects a wider window", () => {
    expect(pagesToRender(5, 20, 3)).toEqual([5, 4, 6, 3, 7, 2, 8]);
  });

  it("uses the default window when none is passed", () => {
    expect(pagesToRender(5, 20)).toEqual(pagesToRender(5, 20, KEEP_WINDOW));
  });
});

describe("layoutSignature", () => {
  it("is stable for the same layout and rounds fractional sizes", () => {
    expect(layoutSignature(1024.2, 768.8, false, 2)).toBe(layoutSignature(1024, 769, false, 2));
  });

  it("changes when orientation, size or dpr changes", () => {
    const base = layoutSignature(1024, 768, false, 2);
    expect(layoutSignature(1024, 768, true, 2)).not.toBe(base); // rotation → spread
    expect(layoutSignature(1200, 768, false, 2)).not.toBe(base); // resize
    expect(layoutSignature(1024, 768, false, 1)).not.toBe(base); // dpr
  });
});

describe("touchRaster", () => {
  it("appends a fresh page as most-recently-used with nothing evicted", () => {
    expect(touchRaster([1, 2, 3], 4, 10)).toEqual({ order: [1, 2, 3, 4], evict: [] });
  });

  it("moves an existing page to the most-recent end without duplicating it", () => {
    expect(touchRaster([1, 2, 3], 1, 10)).toEqual({ order: [2, 3, 1], evict: [] });
  });

  it("evicts the least-recently-used page once over the cap", () => {
    expect(touchRaster([1, 2, 3], 4, 3)).toEqual({ order: [2, 3, 4], evict: [1] });
  });

  it("re-touching a page evicts the true LRU, not the re-touched one", () => {
    // 2 is bumped to the end, so when 5 pushes over the cap, 1 (now oldest) is dropped.
    expect(touchRaster([1, 2, 3], 2, 3)).toEqual({ order: [1, 3, 2], evict: [] });
    expect(touchRaster([1, 3, 2], 5, 3)).toEqual({ order: [3, 2, 5], evict: [1] });
  });

  it("does not mutate the input order", () => {
    const order = [1, 2, 3];
    touchRaster(order, 4, 2);
    expect(order).toEqual([1, 2, 3]);
  });

  it("treats a cap below 1 as 1 rather than emptying the cache", () => {
    expect(touchRaster([1], 2, 0)).toEqual({ order: [2], evict: [1] });
  });

  it("uses the default cap when none is passed", () => {
    const order = Array.from({ length: RASTER_CACHE_CAP }, (_, i) => i + 1);
    const { evict } = touchRaster(order, RASTER_CACHE_CAP + 1);
    expect(evict).toEqual([1]);
  });
});

describe("rasterCap", () => {
  // The measured cost of one fitted US-Letter page, from the reader's own sizing formula.
  const PHONE_PORTRAIT = 820_000;
  const PHONE_LANDSCAPE = 490_000;
  const IPAD_13_PORTRAIT = 5_260_000;
  const IPAD_13_LANDSCAPE = 2_360_000;

  it("leaves a phone exactly where it was — both orientations still clamp to the count", () => {
    expect(rasterCap(PHONE_PORTRAIT)).toBe(RASTER_CACHE_CAP);
    expect(rasterCap(PHONE_LANDSCAPE)).toBe(RASTER_CACHE_CAP);
  });

  it("cuts a 13-inch iPad down from over a gigabyte of decoded image", () => {
    const cap = rasterCap(IPAD_13_PORTRAIT);
    expect(cap).toBeLessThan(RASTER_CACHE_CAP);
    // The bound that matters is bytes, not pages: whatever the count works out to, the decoded
    // pixels it admits must stay inside the budget.
    expect(cap * IPAD_13_PORTRAIT).toBeLessThanOrEqual(RASTER_BUDGET_PX);
    // ~1284 MB before, ~256 MB after.
    expect((cap * IPAD_13_PORTRAIT * 4) / (1024 * 1024)).toBeLessThan(300);
  });

  it("affords a landscape spread more pages than portrait, since each leaf is smaller", () => {
    expect(rasterCap(IPAD_13_LANDSCAPE)).toBeGreaterThan(rasterCap(IPAD_13_PORTRAIT));
  });

  it("never drops below a workable neighbourhood, however huge one page is", () => {
    expect(rasterCap(RASTER_BUDGET_PX * 10)).toBe(RASTER_CACHE_MIN);
  });

  it("falls back to the plain count before the layout has been measured", () => {
    // `canvasPxRef` is 0 until the build pass runs; that is "unknown", not "infinitely large".
    expect(rasterCap(0)).toBe(RASTER_CACHE_CAP);
    expect(rasterCap(Number.NaN)).toBe(RASTER_CACHE_CAP);
  });
});

describe("budgetedPages", () => {
  // The reported crash, in numbers: a 13" iPad portrait page canvas is ~5.1M px, the window
  // asks for five, and the budget must cut that to three.
  const IPAD_13_PAGE_PX = 1988 * 2564;

  it("cuts the 13-inch iPad's five-page window down to three", () => {
    expect(budgetedPages(5, 15, 2, IPAD_13_PAGE_PX)).toEqual([5, 4, 6]);
  });

  it("keeps total live pixels under the budget", () => {
    const kept = budgetedPages(5, 15, 2, IPAD_13_PAGE_PX);
    expect(kept.length * IPAD_13_PAGE_PX).toBeLessThanOrEqual(LIVE_CANVAS_BUDGET_PX);
  });

  it("admits the whole window on a phone, where pages are small enough to afford", () => {
    const phonePagePx = 828 * 1170; // ~1M px — five of these fit easily
    expect(budgetedPages(5, 15, 2, phonePagePx)).toEqual([5, 4, 6, 3, 7]);
  });

  it("drops the FAR edge of the window first, never the page being read", () => {
    // Whatever the budget, the nearest pages survive — index 0 is always the current page.
    for (const px of [1e6, 5e6, 9e6, 20e6]) {
      const kept = budgetedPages(7, 30, 2, px);
      expect(kept[0]).toBe(7);
      expect(kept).toEqual(pagesToRender(7, 30, 2).slice(0, kept.length));
    }
  });

  it("still renders the current page when one canvas alone blows the budget", () => {
    // A blank page you are looking at is the bug we are fixing; never trade it for a saving.
    expect(budgetedPages(5, 15, 2, 50_000_000)).toEqual([5]);
  });

  it("falls back to the unbudgeted window when the canvas size is not yet known", () => {
    expect(budgetedPages(5, 15, 2, 0)).toEqual(pagesToRender(5, 15, 2));
    expect(budgetedPages(5, 15, 2, NaN)).toEqual(pagesToRender(5, 15, 2));
  });

  it("clamps at the document edges like the window it filters", () => {
    expect(budgetedPages(1, 2, 2, IPAD_13_PAGE_PX)).toEqual([1, 2]);
    expect(budgetedPages(1, 0, 2, IPAD_13_PAGE_PX)).toEqual([]);
  });
});

describe("canvasesAffordable", () => {
  it("reports three full-size iPad pages", () => {
    expect(canvasesAffordable(1988 * 2564)).toBe(3);
  });

  it("never reports zero, so there is always a page to draw", () => {
    expect(canvasesAffordable(50_000_000)).toBe(1);
  });
});

describe("stalePages (the never-blank invariant)", () => {
  const live = (pages: number[]) => (n: number) => pages.includes(n);

  it("reports a page that claims to be rendered but holds no canvas", () => {
    // The crash's blank page 5: marked rendered, render cancelled by a pinch, host left empty.
    expect(stalePages([3, 4, 5], new Set(), live([3, 4]))).toEqual([5]);
  });

  it("reports nothing when every claim is backed by a canvas", () => {
    expect(stalePages([3, 4, 5], new Set(), live([3, 4, 5]))).toEqual([]);
  });

  it("never reports an in-flight page, so a second concurrent render can't start", () => {
    // pdf.js paints WHITE if the same page renders twice at once — un-claiming a page whose
    // render simply has not attached yet would recreate the very bug.
    expect(stalePages([3, 4, 5], new Set([5]), live([3, 4]))).toEqual([]);
  });

  it("reports several stale claims at once", () => {
    expect(stalePages([1, 2, 3, 4], new Set([2]), live([1]))).toEqual([3, 4]);
  });

  it("handles an empty claim set", () => {
    expect(stalePages([], new Set(), live([]))).toEqual([]);
  });
});

describe("placeholderPx", () => {
  // The budget below is arithmetic about a size the reader actually allocates, so the two must
  // agree: a placeholder is drawn at PLACEHOLDER_SCALE in EACH dimension.
  it("costs the square of the linear scale", () => {
    expect(placeholderPx(1_000_000)).toBeCloseTo(1_000_000 * PLACEHOLDER_SCALE ** 2);
  });

  it("is ~9% of a full canvas — the number the budget is sized against", () => {
    expect(placeholderPx(1) / 1).toBeCloseTo(0.09);
  });

  it("reports nothing when the layout has not been measured", () => {
    expect(placeholderPx(0)).toBe(0);
  });
});

describe("placeholder budget (the unbounded term)", () => {
  const IPAD_13_PAGE_PX = 1988 * 2564;

  it("bounds a 200-page scan paged end to end", () => {
    // BEFORE: one placeholder per page ever visited, forever — 200 x 1.84MB = ~368MB of
    // invisible backing store, six times the live budget it sat next to.
    const kept = budgetedPages(150, 200, PLACEHOLDER_WINDOW, placeholderPx(IPAD_13_PAGE_PX), PLACEHOLDER_BUDGET_PX);
    expect(kept.length).toBeLessThan(200);
    expect(kept.length * placeholderPx(IPAD_13_PAGE_PX)).toBeLessThanOrEqual(PLACEHOLDER_BUDGET_PX);
  });

  it("still affords many more placeholders than live canvases", () => {
    // The whole point of keeping them: a placeholder is a tenth of the cost and its job is to
    // already be there when a flick outruns the renderer.
    const placeholders = budgetedPages(50, 200, PLACEHOLDER_WINDOW, placeholderPx(IPAD_13_PAGE_PX), PLACEHOLDER_BUDGET_PX);
    const live = budgetedPages(50, 200, KEEP_WINDOW, IPAD_13_PAGE_PX, LIVE_CANVAS_BUDGET_PX);
    expect(placeholders.length).toBeGreaterThan(live.length);
  });

  it("keeps every live page as a placeholder candidate too, at every page size", () => {
    // THE ORDERING INVARIANT the sweep depends on: the two budgets are prefixes of the SAME
    // nearest-first window, so the live set must always be contained in the placeholder set. If
    // it ever weren't, the sweep would evict a page it also wants sharp — emptying the host of
    // the page being read, which is the blank the whole fix exists to prevent. 0 = the layout
    // has not been measured yet, where both fall back to their unbudgeted windows.
    for (const canvasPx of [0, 5e5, 1e6, IPAD_13_PAGE_PX, 12e6, 50e6]) {
      const placeholders = new Set(
        budgetedPages(50, 200, PLACEHOLDER_WINDOW, placeholderPx(canvasPx), PLACEHOLDER_BUDGET_PX),
      );
      for (const n of budgetedPages(50, 200, KEEP_WINDOW, canvasPx, LIVE_CANVAS_BUDGET_PX)) {
        expect(placeholders.has(n)).toBe(true);
      }
    }
  });
});

describe("residentAction", () => {
  const live = new Set([5, 4, 6]);
  const placeholders = new Set([1, 2, 3, 4, 5, 6, 7, 8]);

  it("keeps the page being read sharp", () => {
    expect(residentAction(5, live, placeholders)).toBe("keep-full");
  });

  it("demotes a page that left the live budget", () => {
    expect(residentAction(3, live, placeholders)).toBe("placeholder");
  });

  it("evicts a page too far away to be worth even a placeholder", () => {
    // The ~300KB JPEG in the raster cache already covers its restore, and it is nowhere near
    // the screen to look blank meanwhile.
    expect(residentAction(40, live, placeholders)).toBe("evict");
  });

  it("demotes a STRAY full canvas — the one a released render attached anyway", () => {
    // The leak this exists to catch: `release()` dropped page 3's claim while its render was
    // awaiting getPage, so the canvas that landed belongs to no claim set. Iterating the
    // claims alone could never reach it, and nothing would ever free it.
    expect(residentAction(3, live, placeholders)).not.toBe("keep-full");
  });
});

describe("sweepAction (the never-blank, never-blurry revisit)", () => {
  const live = new Set([5, 4, 6]);
  const placeholders = new Set([1, 2, 3, 4, 5, 6, 7, 8]);

  it("keeps a raster img at ANY distance — imgs sit outside both pixel budgets", () => {
    expect(sweepAction(3, "img", live, placeholders, true)).toBe("keep-img");
    expect(sweepAction(40, "img", live, placeholders, true)).toBe("keep-img");
    expect(sweepAction(200, "img", live, placeholders, true)).toBe("keep-img");
  });

  it("keeps the page being read on its pristine render canvas, not the JPEG", () => {
    expect(sweepAction(5, "full-canvas", live, placeholders, true)).toBe("keep-full");
  });

  it("upgrades a low-res placeholder to the full-res img the moment the raster exists", () => {
    expect(sweepAction(3, "placeholder", live, placeholders, true)).toBe("demote-to-img");
  });

  it("demotes a full canvas leaving the live window to the img, never to the 0.3x copy", () => {
    expect(sweepAction(3, "full-canvas", live, placeholders, true)).toBe("demote-to-img");
    expect(sweepAction(40, "full-canvas", live, placeholders, true)).toBe("demote-to-img");
  });

  it("tears down an img whose raster was LRU-evicted — it could go blank after a purge", () => {
    expect(sweepAction(40, "img", live, placeholders, false)).toBe("evict");
  });

  it("reduces exactly to residentAction when no raster exists (the encode-failure fallback)", () => {
    for (const state of ["full-canvas", "placeholder"] as const) {
      for (const n of [5, 3, 40]) {
        expect(sweepAction(n, state, live, placeholders, false)).toBe(
          residentAction(n, live, placeholders),
        );
      }
    }
  });
});

describe("renderPlan (once rendered, never rendered again)", () => {
  const none = new Set<number>();

  it("never fresh-renders a raster-backed page — the img IS the display", () => {
    expect(renderPlan(3, none, none, true, "empty")).toBe("attach-img");
    expect(renderPlan(3, none, none, true, "placeholder")).toBe("attach-img");
    expect(renderPlan(3, none, none, true, "full-canvas")).toBe("attach-img");
  });

  it("only bumps the LRU when the img is already on the page — the idempotent revisit", () => {
    expect(renderPlan(3, none, none, true, "img")).toBe("bump-lru");
  });

  it("fresh-renders only a page with no raster at all", () => {
    expect(renderPlan(3, none, none, false, "empty")).toBe("fresh-render");
  });

  it("skips a claimed or in-flight page so a second concurrent render can't start", () => {
    expect(renderPlan(3, new Set([3]), none, true, "empty")).toBe("skip");
    expect(renderPlan(3, none, new Set([3]), false, "empty")).toBe("skip");
  });

  it("reads a page back off disk instead of re-decoding it", () => {
    expect(renderPlan(3, none, none, false, "empty", true)).toBe("restore-disk");
    expect(renderPlan(3, none, none, false, "placeholder", true)).toBe("restore-disk");
  });

  it("prefers the memory raster to the disk copy — no I/O when the pixels are already here", () => {
    expect(renderPlan(3, none, none, true, "empty", true)).toBe("attach-img");
    expect(renderPlan(3, none, none, true, "img", true)).toBe("bump-lru");
  });

  it("still fresh-renders a page that is in neither cache", () => {
    expect(renderPlan(3, none, none, false, "empty", false)).toBe("fresh-render");
  });

  it("skip outranks the disk copy — a claimed page is nobody else's to touch", () => {
    expect(renderPlan(3, new Set([3]), none, false, "empty", true)).toBe("skip");
    expect(renderPlan(3, none, new Set([3]), false, "empty", true)).toBe("skip");
  });
});

describe("diskRestoreTargets (the hot set over the on-disk document)", () => {
  const no = () => false;
  const all = () => true;

  it("restores the pages around the reader, nearest first and ahead before behind", () => {
    expect(diskRestoreTargets(5, 20, 2, all, no, no)).toEqual([5, 6, 4, 7, 3]);
  });

  it("clamps to the document at both ends", () => {
    expect(diskRestoreTargets(1, 3, 5, all, no, no)).toEqual([1, 2, 3]);
    expect(diskRestoreTargets(3, 3, 5, all, no, no)).toEqual([3, 2, 1]);
  });

  it("skips pages already in memory — the disk read would buy nothing", () => {
    expect(diskRestoreTargets(5, 20, 2, all, (n) => n === 5, no)).toEqual([6, 4, 7, 3]);
  });

  it("skips pages that are rendering or already being read back", () => {
    expect(diskRestoreTargets(5, 20, 1, all, no, (n) => n === 6)).toEqual([5, 4]);
  });

  it("is empty when nothing in the window is on disk", () => {
    expect(diskRestoreTargets(5, 20, 3, no, no, no)).toEqual([]);
  });

  it("is empty for a document with no pages", () => {
    expect(diskRestoreTargets(1, 0, 3, all, no, no)).toEqual([]);
  });

  it("narrows the window to what the raster cap can hold", () => {
    // 2 × 5 + 1 = 11 fits under 12; 2 × 6 + 1 = 13 would not.
    expect(diskRestoreWindow(12, 12)).toBe(5);
    expect(diskRestoreWindow(12, 13)).toBe(6);
    expect(diskRestoreWindow(12, 64)).toBe(12); // the phone case is unchanged
    expect(diskRestoreWindow(12, 1)).toBe(0);
    expect(diskRestoreTargets(20, 40, 12, all, no, no, 12)).toHaveLength(11);
  });

  it("comes to rest: restoring the window never evicts one of its own pages", () => {
    // The pump as the reader runs it, at rest on page 20 of a fully cached 40-page scan with
    // the ~12-page cap a 13-inch iPad gets: each completion restores the nearest target and
    // bumps it through the LRU. A window wider than the cap evicts a window page on every
    // restore, and that page is a target again — the pump never stops.
    const cap = 12;
    let order: number[] = [];
    const resident = new Set<number>();
    let restores = 0;
    for (; restores < 200; restores++) {
      const [next] = diskRestoreTargets(20, 40, PLACEHOLDER_WINDOW, all, (n) => resident.has(n), no, cap);
      if (next === undefined) break;
      resident.add(next);
      const t = touchRaster(order, next, cap);
      order = t.order;
      for (const p of t.evict) resident.delete(p);
    }
    expect(restores).toBeLessThan(200);
    expect(diskRestoreTargets(20, 40, PLACEHOLDER_WINDOW, all, (n) => resident.has(n), no, cap)).toEqual([]);
  });
});

describe("prerenderOrder (the whole document, in the background)", () => {
  const nothingCached = () => false;

  it("covers every page of the document", () => {
    expect(prerenderOrder(1, 5, nothingCached).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it("works outward from where the reader is, forward on a tie", () => {
    expect(prerenderOrder(3, 5, nothingCached)).toEqual([3, 4, 2, 5, 1]);
  });

  it("skips what is already cached, so an interrupted pass resumes", () => {
    expect(prerenderOrder(1, 5, (n) => n <= 3)).toEqual([4, 5]);
  });

  it("is empty once the whole document is cached", () => {
    expect(prerenderOrder(1, 5, () => true)).toEqual([]);
  });

  it("clamps a current page outside the document", () => {
    expect(prerenderOrder(99, 3, nothingCached)).toEqual([3, 2, 1]);
    expect(prerenderOrder(0, 3, nothingCached)).toEqual([1, 2, 3]);
  });

  it("is empty for a document with no pages", () => {
    expect(prerenderOrder(1, 0, nothingCached)).toEqual([]);
  });
});

describe("imgAttachTargets (every cached page shows its pixels)", () => {
  it("attaches every raster whose host shows nothing", () => {
    expect(imgAttachTargets([1, 2, 3], new Set(), new Set())).toEqual([1, 2, 3]);
  });

  it("leaves painted hosts to the sweep and in-flight hosts to their render", () => {
    expect(imgAttachTargets([1, 2, 3, 4], new Set([2]), new Set([3]))).toEqual([1, 4]);
  });

  it("is empty when everything already shows", () => {
    expect(imgAttachTargets([1, 2], new Set([1, 2]), new Set())).toEqual([]);
  });
});
