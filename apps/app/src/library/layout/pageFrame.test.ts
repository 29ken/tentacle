import { describe, expect, it } from "vitest";
import { PAGE_MARGIN, pageEdgeShadow, pageSlotHeight, pageSlotWidth } from "./pageFrame.ts";

/**
 * How far past an edge a `box-shadow` layer actually paints: the rectangle is grown by the spread,
 * moved by the offset, then blurred half its radius each way. Anything above zero on the gutter
 * side is a mark landing on the facing page.
 */
/** One `box-shadow` layer's lengths. A bare `0` carries no unit, so the colour is what is dropped. */
const parse = (layer: string) => {
  const [dx = 0, dy = 0, blur = 0, spread = 0] = layer
    .trim()
    .split(/\s+/)
    .filter((t) => /^-?\d*\.?\d+(px)?$/.test(t))
    .map(parseFloat);
  return { dx, dy, blur, spread };
};
const overhang = (layer: string, side: "left" | "right"): number => {
  const { dx, blur, spread } = parse(layer);
  return spread + (side === "right" ? dx : -dx) + blur / 2;
};
/** The layers of a shadow, split on the commas that are not inside an `rgba(…)`. */
const layers = (shadow: string): string[] => shadow.split(/,(?![^(]*\))/);
/** The worst overhang across every layer of a shadow. */
const worst = (shadow: string, side: "left" | "right"): number =>
  Math.max(...layers(shadow).map((l) => overhang(l, side)));
/**
 * The worst overhang across the BLURRED layers only.
 *
 * The hairlines are exact — a 1px line along the top runs the page's full width by design, so it
 * reaches the gutter and joins the facing page's into one continuous edge across the spread. It is
 * the blur, which no browser places to the pixel, that has to hold back from the join.
 */
const worstBlurred = (shadow: string, side: "left" | "right"): number =>
  Math.max(
    ...layers(shadow)
      .filter((l) => parse(l).blur > 0)
      .map((l) => overhang(l, side)),
  );

describe("pageSlotWidth", () => {
  it("takes off two margins for a spread, not one per page", () => {
    // The leaves abut, so the host loses its outer margins ONCE and the rest is halved.
    expect(pageSlotWidth(1000, 2)).toBe((1000 - PAGE_MARGIN * 2) / 2);
  });

  it("leaves a lone page the host less its margins", () => {
    expect(pageSlotWidth(1000, 1)).toBe(1000 - PAGE_MARGIN * 2);
    expect(pageSlotHeight(800)).toBe(800 - PAGE_MARGIN * 2);
  });

  it("never returns a slot a page cannot be fitted into", () => {
    expect(pageSlotWidth(4, 2)).toBeGreaterThan(0);
    expect(pageSlotWidth(1000, 0)).toBe(1000 - PAGE_MARGIN * 2); // degenerate count floors at one
  });
});

describe("pageEdgeShadow", () => {
  it("frames a page standing alone on all four sides", () => {
    const alone = pageEdgeShadow("alone");
    expect(alone).toContain("0 0 0 1px"); // the ring
    expect(worst(alone, "left")).toBeGreaterThan(0);
    expect(worst(alone, "right")).toBeGreaterThan(0);
  });

  it("never crosses the gutter", () => {
    // The join is the point of the whole module: an open book has one sheet there, not two edges.
    expect(worst(pageEdgeShadow("left"), "right")).toBeLessThanOrEqual(0);
    expect(worst(pageEdgeShadow("right"), "left")).toBeLessThanOrEqual(0);
  });

  it("keeps the blur clear of the gutter, not merely up against it", () => {
    // Landing exactly ON the edge is not enough — WebKit's blur runs wider than the spec's
    // `blur / 2`, and the smudge that leaks through lands on ONE of the two leaves (see
    // `pageFrame`). Several pixels of clearance is what makes the join read as paper.
    expect(worstBlurred(pageEdgeShadow("left"), "right")).toBeLessThanOrEqual(-4);
    expect(worstBlurred(pageEdgeShadow("right"), "left")).toBeLessThanOrEqual(-4);
  });

  it("still lifts the spread's outer edges off the reader", () => {
    expect(worst(pageEdgeShadow("left"), "left")).toBeGreaterThanOrEqual(4);
    expect(worst(pageEdgeShadow("right"), "right")).toBeGreaterThanOrEqual(4);
  });

  it("keeps a hairline on the outer edge of each leaf", () => {
    expect(pageEdgeShadow("left")).toContain("-1px 0 0 0");
    expect(pageEdgeShadow("right")).toContain("1px 0 0 0");
  });
});
