import { describe, expect, it } from "vitest";
import {
  CANONICAL_SCALE,
  DEFAULT_ENGRAVING_SIZE,
  ENGRAVING_SIZES,
  MAX_VIEW_FACTOR,
  MIN_VIEW_FACTOR,
  FROZEN_PAGE_ASPECT,
  FROZEN_PAGE_WIDTH_UNITS,
  MAX_ENGRAVING_UNITS,
  MIN_ENGRAVING_UNITS,
  clampEngravingUnits,
  clampView,
  fitContentScale,
  fitPageContain,
  fitPageScale,
  fitSpreadContain,
  frozenPageWidthPx,
  frozenStaffSpacePx,
  liveStageScale,
  nextEngravingSize,
  readingFitScale,
  scrollForZoom,
  unionBox,
  unitsForSize,
  unitsToFit,
  viewPercent,
} from "./frozenLayout.ts";

describe("the frozen surface", () => {
  it("is a fixed size that no container can influence", () => {
    // The whole freeze rests on this: the page's pixel width is a constant, so OSMD's
    // pageWidth = containerPx / zoom / 10 is a constant too, on every device.
    expect(frozenPageWidthPx()).toBe(FROZEN_PAGE_WIDTH_UNITS * 10 * CANONICAL_SCALE);
    expect(frozenStaffSpacePx()).toBe(10 * CANONICAL_SCALE);
  });

  it("is parameterized by units, with the zero-arg call frozen at today's default", () => {
    // NO behavior change at the default: every caller passing nothing gets exactly L.
    expect(frozenPageWidthPx()).toBe(frozenPageWidthPx(FROZEN_PAGE_WIDTH_UNITS));
    expect(frozenPageWidthPx(100)).toBe(100 * 10 * CANONICAL_SCALE);
  });
});

describe("engraving sizes", () => {
  it("names four deterministic layouts, ordered smallest notes → largest", () => {
    expect(ENGRAVING_SIZES.map((s) => s.key)).toEqual(["S", "M", "L", "XL"]);
    // Fewer units = bigger staff — the list must be strictly descending in units.
    const units = ENGRAVING_SIZES.map((s) => s.units);
    expect([...units].sort((a, b) => b - a)).toEqual(units);
  });

  it("keeps L as the calibrated default the frozen constant documents", () => {
    expect(unitsForSize("L")).toBe(FROZEN_PAGE_WIDTH_UNITS);
    expect(unitsForSize(DEFAULT_ENGRAVING_SIZE)).toBe(FROZEN_PAGE_WIDTH_UNITS);
  });

  it("resolves every preset key to its units", () => {
    for (const s of ENGRAVING_SIZES) expect(unitsForSize(s.key)).toBe(s.units);
  });

  it("degrades any non-preset value to L rather than an un-engraveable page", () => {
    expect(unitsForSize("XXL")).toBe(FROZEN_PAGE_WIDTH_UNITS);
    expect(unitsForSize(null)).toBe(FROZEN_PAGE_WIDTH_UNITS);
    expect(unitsForSize(undefined)).toBe(FROZEN_PAGE_WIDTH_UNITS);
  });

  it("cycles S→M→L→XL→S — the top-bar button's tap order", () => {
    expect(nextEngravingSize("S")).toBe("M");
    expect(nextEngravingSize("M")).toBe("L");
    expect(nextEngravingSize("L")).toBe("XL");
    expect(nextEngravingSize("XL")).toBe("S");
  });

  it("gives bigger on-screen notes for fewer units — the whole point of the knob", () => {
    // The same viewport fits the narrower (XL) page at a larger transform scale, which is
    // exactly what makes its staff spaces bigger on the glass.
    const availW = 1000;
    expect(fitPageScale(availW, unitsForSize("XL"))!).toBeGreaterThan(
      fitPageScale(availW, unitsForSize("S"))!,
    );
  });

  it("does not move the staff-space pixel scale — anchors convert identically at every size", () => {
    // The size knob changes units-per-page, not px-per-unit: a mark offset in staff spaces
    // multiplies by the same 20px whatever size the score is locked at.
    expect(frozenStaffSpacePx()).toBe(10 * CANONICAL_SCALE);
  });

  it("fits with an explicit default-units arg exactly as with none — all three fits", () => {
    expect(fitPageScale(1000, FROZEN_PAGE_WIDTH_UNITS)).toBe(fitPageScale(1000));
    expect(fitPageContain(1000, 1333, FROZEN_PAGE_WIDTH_UNITS)).toBe(fitPageContain(1000, 1333));
    expect(fitSpreadContain(1366, 950, FROZEN_PAGE_WIDTH_UNITS)).toBe(fitSpreadContain(1366, 950));
  });
});

describe("fitPageScale", () => {
  it("scales the page to the available width", () => {
    const s = fitPageScale(frozenPageWidthPx());
    expect(s).not.toBeNull();
    // Slightly under 1 — the slack that keeps the fit from tripping the scrollbar.
    expect(s!).toBeLessThan(1);
    expect(s!).toBeGreaterThan(0.95);
  });

  it("refuses a container it cannot measure", () => {
    expect(fitPageScale(0)).toBeNull();
    expect(fitPageScale(Number.NaN)).toBeNull();
  });
});

describe("fitPageContain", () => {
  const pageW = frozenPageWidthPx();
  const pageH = pageW * FROZEN_PAGE_ASPECT;

  it("shows ONE whole page — the page never exceeds the viewport on either axis", () => {
    // An upright iPad: roughly 3:4. Fitting to width alone left the page taller than this and
    // the next page peeked; contain must keep the whole page inside the box.
    const availW = 1000;
    const availH = 1333;
    const s = fitPageContain(availW, availH)!;
    expect(s).not.toBeNull();
    expect(pageW * s).toBeLessThanOrEqual(availW);
    expect(pageH * s).toBeLessThanOrEqual(availH);
  });

  it("binds on HEIGHT for an upright iPad, so it is tighter than the width-only fit", () => {
    const availW = 1000;
    const availH = 1333;
    // The bug was width-fit; contain must be no larger, and strictly smaller when height binds.
    expect(fitPageContain(availW, availH)!).toBeLessThan(fitPageScale(availW)!);
  });

  it("matches the width fit on a tall narrow phone — phone reading is unchanged", () => {
    // A phone is far taller than an A4 page fitted to its width, so width is the binding term
    // and contain collapses to exactly the width fit.
    const availW = 390;
    const availH = 844;
    expect(fitPageContain(availW, availH)!).toBeCloseTo(fitPageScale(availW)!, 10);
  });

  it("refuses a container it cannot measure", () => {
    expect(fitPageContain(0, 500)).toBeNull();
    expect(fitPageContain(500, 0)).toBeNull();
    expect(fitPageContain(Number.NaN, 500)).toBeNull();
  });
});

describe("readingFitScale", () => {
  const pageW = frozenPageWidthPx();
  const pageH = pageW * FROZEN_PAGE_ASPECT;
  const inline = { immersive: false, spread: false, horizontal: false };
  const reader = { immersive: true, spread: false, horizontal: false };

  it("measures WIDTH ONLY on an inline surface — its height is the sheet's own output", () => {
    // The scales / play-along sheets are auto-height boxes: as tall as the engraving in them.
    // Whatever height is reported, the fit must be the same — the width fit.
    for (const availH of [120, 400, 2000]) {
      expect(readingFitScale(inline, 430, availH)).toBeCloseTo(fitPageScale(430)!, 10);
    }
  });

  it("does not shrink when its own output is fed back in as the height — the Scales crash", () => {
    // Exactly the loop that took the screen down: fit the sheet, let the box become as tall as
    // the sheet now is, re-fit against THAT, and round-trip it. A height-measuring fit walks
    // down forever (React gave up at ~50 nested updates with "Maximum update depth exceeded");
    // the width fit is a fixed point on the first pass.
    const availW = 430;
    let fit = readingFitScale(inline, availW, 200)!;
    const first = fit;
    for (let pass = 0; pass < 50; pass++) {
      const boxH = pageH * fit; // the box is exactly as tall as the sheet it contains
      fit = readingFitScale(inline, availW, boxH)!;
    }
    expect(fit).toBe(first);

    // And the contrast that makes the point: under the same feedback a height-measuring fit has
    // no fixed point at all — every pass is strictly smaller than the one before, forever. That
    // is why an inline surface must never use one, and why this is about termination, not taste.
    let bad = fitPageContain(availW, 200)!;
    for (let pass = 0; pass < 50; pass++) {
      const next = fitPageContain(availW, pageH * bad)!;
      expect(next).toBeLessThan(bad);
      bad = next;
    }
    expect(bad).toBeLessThan(first);
  });

  it("contains one whole page in the immersive reader, upright — the '1.5 pages' fix holds", () => {
    const s = readingFitScale(reader, 1000, 1333)!;
    expect(pageW * s).toBeLessThanOrEqual(1000);
    expect(pageH * s).toBeLessThanOrEqual(1333);
    expect(s).toBe(fitPageContain(1000, 1333));
  });

  it("fills the width in immersive landscape with vertical turns — the half-page read", () => {
    expect(readingFitScale(reader, 1366, 950)).toBe(fitPageScale(1366));
  });

  it("contains the page in immersive landscape when turns go SIDEWAYS", () => {
    // Sideways the turn gate claims every drag, so a page taller than the glass would strand
    // its bottom half; landscape therefore contains instead.
    const sideways = { immersive: true, spread: false, horizontal: true };
    expect(readingFitScale(sideways, 1366, 950)).toBe(fitPageContain(1366, 950));
  });

  it("fits a whole ROW when the spread is open", () => {
    const spread = { immersive: true, spread: true, horizontal: false };
    expect(readingFitScale(spread, 1366, 950)).toBe(fitSpreadContain(1366, 950));
  });

  it("carries the engraving size through, and refuses a container it cannot measure", () => {
    expect(readingFitScale(inline, 430, 900, 140)).toBe(fitPageScale(430, 140));
    expect(readingFitScale(reader, 1000, 1333, 140)).toBe(fitPageContain(1000, 1333, 140));
    expect(readingFitScale(inline, 0, 900)).toBeNull();
    expect(readingFitScale(reader, 0, 900)).toBeNull();
    // A container with no HEIGHT yet is a mount-time transient, not an unmeasurable box: the
    // width fit answers it (as it always did) and the resize observer refits once it has one.
    expect(readingFitScale(reader, 1000, 0)).toBe(fitPageScale(1000));
  });
});

describe("fitContentScale", () => {
  const stage = { w: 800, h: 300 };

  it("blows a short scale up to fill the stage — the live-stage case", () => {
    // A two-bar scale drawn in the top corner of an A4 page. Fitting the PAGE would leave it
    // tiny; fitting its content spreads it across the stage.
    const scale = fitContentScale(stage.w, stage.h, { x: 40, y: 40, width: 400, height: 90 });
    expect(scale).not.toBeNull();
    expect(scale!).toBeGreaterThan(1.9); // width-limited: ~800/400
  });

  it("comes out below 1 for content taller than the stage, so a long score still scrolls", () => {
    const scale = fitContentScale(stage.w, stage.h, { x: 0, y: 0, width: 400, height: 4000 });
    expect(scale!).toBeLessThan(1);
  });

  it("has no answer when nothing was drawn", () => {
    expect(fitContentScale(stage.w, stage.h, null)).toBeNull();
    expect(fitContentScale(stage.w, stage.h, { x: 0, y: 0, width: 0, height: 10 })).toBeNull();
  });
});

describe("clampView", () => {
  it("bounds zoom as a multiple of page-fit, so the limits mean the same on every device", () => {
    expect(clampView(100, 0.5)).toBe(0.5 * MAX_VIEW_FACTOR);
    // The floor is the fit itself — sub-fit zoom is not a thing (PDF parity).
    expect(clampView(0.0001, 0.5)).toBe(0.5 * MIN_VIEW_FACTOR);
    expect(MIN_VIEW_FACTOR).toBe(1);
    expect(clampView(0.75, 0.5)).toBe(0.75);
  });

  it("degrades to the fit scale rather than producing NaN geometry", () => {
    expect(clampView(Number.NaN, 0.5)).toBe(0.5);
    expect(clampView(1, 0)).toBe(1);
  });
});

describe("viewPercent", () => {
  it("calls page-fit 100%", () => {
    expect(viewPercent(0.4, 0.4)).toBe(100);
    expect(viewPercent(0.8, 0.4)).toBe(200);
  });
});

describe("unionBox", () => {
  it("covers every box", () => {
    expect(unionBox([
      { x: 10, y: 5, width: 10, height: 10 },
      { x: 0, y: 20, width: 5, height: 5 },
    ])).toEqual({ x: 0, y: 5, width: 20, height: 20 });
  });

  it("is null rather than a zero box when there is nothing usable", () => {
    // A zero box would divide into Infinity in every fit calculation downstream.
    expect(unionBox([])).toBeNull();
    expect(unionBox([{ x: Number.NaN, y: 0, width: 1, height: 1 }])).toBeNull();
  });
});

describe("scrollForZoom", () => {
  it("holds the point under the fingers still", () => {
    // The focal point sits 100px into the viewport, over content coordinate 300 at scale 1.
    const before = { left: 200, top: 0 };
    const focal = { x: 100, y: 0 };
    const after = scrollForZoom(before, focal, 1, 2);
    // At scale 2 that content coordinate is at 600, so it must be 100px into the viewport.
    expect(after.left + focal.x).toBe(600);
  });

  it("is the identity when the scale does not change", () => {
    const s = { left: 40, top: 90 };
    expect(scrollForZoom(s, { x: 10, y: 10 }, 1.5, 1.5)).toEqual(s);
  });

  it("passes the scroll through untouched on a degenerate scale", () => {
    const s = { left: 40, top: 90 };
    expect(scrollForZoom(s, { x: 10, y: 10 }, 0, 2)).toEqual(s);
  });
});

// REGRESSION: the live-stage auto-fit lost its "only ever ENLARGES" rule. `fitContentScale`
// takes the MIN of the width and height terms, so for any real piece — a first page of music
// taller than the stage — the height term won and the sheet was scaled DOWN to the clamp floor
// of half page-fit: the score shrank to half the stage width the moment the user pressed play.
// A score too tall for the stage is simply long, and a long score must stay at reading size
// and scroll under the cursor, which is what it did before.
describe("liveStageScale", () => {
  it("never shrinks a long score below page fit", () => {
    // A 13" iPad live stage against a full A4 first page: availW 1000, availH 500.
    const pageFit = fitPageScale(1000)!;
    const content = fitContentScale(1000, 500, { x: 0, y: 0, width: 1900, height: 2600 });
    expect(content!).toBeLessThan(pageFit); // the regression's precondition
    expect(liveStageScale(pageFit, content)).toBe(pageFit);
  });

  it("still enlarges a one-line scale to fill the stage — the case it exists for", () => {
    // Page-relative so the assertion survives a change to the engraving width: a one-line scale
    // occupies a fraction of the page width and is short, so it can be scaled past page-fit.
    const w = frozenPageWidthPx();
    const pageFit = fitPageScale(w)!;
    const content = fitContentScale(w, w * 0.5, { x: 0, y: 0, width: w * 0.6, height: w * 0.1 });
    expect(content!).toBeGreaterThan(pageFit);
    expect(liveStageScale(pageFit, content)).toBe(content);
  });

  it("falls back to page fit when there is no measured content", () => {
    const pageFit = fitPageScale(1000)!;
    expect(liveStageScale(pageFit, null)).toBe(pageFit);
    expect(liveStageScale(pageFit, 0)).toBe(pageFit);
    expect(liveStageScale(pageFit, Number.NaN)).toBe(pageFit);
  });
});

describe("fitSpreadContain", () => {
  it("fits one whole ROW — two pages side by side — inside the viewport", () => {
    const pageW = frozenPageWidthPx();
    const pageH = pageW * FROZEN_PAGE_ASPECT;
    // A 13" iPad-ish landscape viewport: wider than a page row is tall.
    const s = fitSpreadContain(1366, 950)!;
    expect(s * pageW * 2).toBeLessThanOrEqual(1366); // the row fits the width…
    expect(s * pageH).toBeLessThanOrEqual(950); // …and one page fits the height
  });

  it("is height-limited on a landscape screen (2×A4 is wider-aspect than the screen)", () => {
    // 2×A4 aspect ≈ 1.41 vs a 4:3 iPad's ≈ 1.33: the height term must be the binding one,
    // which is what makes the spread fill almost the whole width — the point of the mode.
    const pageW = frozenPageWidthPx();
    const pageH = pageW * FROZEN_PAGE_ASPECT;
    const s = fitSpreadContain(1366, 950)!;
    expect(s).toBeCloseTo((950 * 0.98) / pageH, 6);
  });

  it("is exactly half the single-page width fit for the same width", () => {
    // Tall viewport so both are width-limited: two pages across = half the scale of one.
    const one = fitPageScale(1000)!;
    const two = fitSpreadContain(1000, 100000)!;
    expect(two).toBeCloseTo(one / 2, 6);
  });

  it("rejects degenerate viewports", () => {
    expect(fitSpreadContain(0, 500)).toBeNull();
    expect(fitSpreadContain(500, 0)).toBeNull();
    expect(fitSpreadContain(Number.NaN, 500)).toBeNull();
  });
});

describe("unitsToFit — deriving a size from the user's fullest page", () => {
  it("is the identity (within the legibility band) when the page already fits", () => {
    // target === capacity ⇒ scale by sqrt(1) = 1: nothing to change.
    expect(unitsToFit(72, 12, 12)).toBe(72);
    expect(unitsToFit(100, 20, 20)).toBe(100);
  });

  it("moves capacity by units² — sqrt(target/capacity)", () => {
    // Doubling the wanted measures needs sqrt(2)× the units (≈1.414), NOT 2×: capacity is
    // quadratic in the page width, so a modest widening buys a lot of measures.
    expect(unitsToFit(72, 10, 20)).toBeCloseTo(72 * Math.SQRT2, 6);
    // Four× the measures is exactly 2× the units.
    expect(unitsToFit(60, 10, 40)).toBeCloseTo(120, 6);
  });

  it("is monotonic: more target measures ⇒ more units ⇒ smaller notes", () => {
    const a = unitsToFit(72, 12, 8);
    const b = unitsToFit(72, 12, 12);
    const c = unitsToFit(72, 12, 18);
    const d = unitsToFit(72, 12, 24);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(c).toBeLessThan(d);
  });

  it("shrinks the staff for a dense page and enlarges it for a sparse one", () => {
    // Dense (more measures than fit) → MORE units than the starting 72.
    expect(unitsToFit(72, 12, 20)).toBeGreaterThan(72);
    // Sparse (a half-empty page) → FEWER units than 72.
    expect(unitsToFit(72, 12, 6)).toBeLessThan(72);
  });

  it("clamps into the legibility band, both ends", () => {
    // A page so crammed it would need a microscopic staff is pinned at the density floor.
    expect(unitsToFit(72, 4, 400)).toBe(MAX_ENGRAVING_UNITS);
    // A nearly-empty page is pinned at the big-note ceiling rather than one bar filling the glass.
    expect(unitsToFit(72, 40, 1)).toBe(MIN_ENGRAVING_UNITS);
  });

  it("leaves the size untouched (clamped) for a non-finite or non-positive input", () => {
    // No defensible fit for a zero capacity / target — the current size survives, only clamped.
    expect(unitsToFit(72, 0, 12)).toBe(72);
    expect(unitsToFit(72, 12, 0)).toBe(72);
    expect(unitsToFit(72, 12, Number.NaN)).toBe(72);
    // A corrupt current size falls back to the calibrated default, clamped into the band.
    expect(unitsToFit(Number.NaN, 12, 12)).toBe(clampEngravingUnits(FROZEN_PAGE_WIDTH_UNITS));
  });

  it("converges in one step: re-deriving at the fitted size is a no-op", () => {
    // The units² model is a fixed point — capacity(u) = C0·(u/u0)², so once units are set to
    // fit M the re-measured capacity IS M and the second derive returns the same units. This is
    // the property ScoreView's derive loop leans on to settle in a single re-render.
    const u0 = 72;
    const C0 = 12;
    const M = 20;
    const u1 = unitsToFit(u0, C0, M); // first derive
    const C1 = C0 * (u1 / u0) ** 2; // modeled capacity at the new size
    expect(C1).toBeCloseTo(M, 6);
    expect(unitsToFit(u1, C1, M)).toBeCloseTo(u1, 6); // second derive holds still
  });
});
