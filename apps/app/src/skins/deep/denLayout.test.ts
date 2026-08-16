import { describe, expect, it } from "vitest";
import { itemPx, itemScale, placeDen, toWorld, type DenItem } from "./denLayout.ts";

const item = (id: string): DenItem => ({
  id,
  artId: id,
  kind: "locked",
  seam: 0,
  label: id,
});

describe("den layout", () => {
  it("spreads every row edge to edge, inset from the screen sides", () => {
    const placed = placeDen([["a", "b", "c"].map(item), ["d", "e"].map(item)]);
    const row0 = placed.filter((p) => p.row === 0);
    expect(row0[0].nx).toBeCloseTo(0.075); // first piece at the inset
    expect(row0[2].nx).toBeCloseTo(0.925); // last piece at the far inset
    expect(row0[1].nx).toBeCloseTo(0.5); // the middle is centred
    // the second row spans the same width, so nothing hugs one side
    const row1 = placed.filter((p) => p.row === 1);
    expect(row1[0].nx).toBeCloseTo(0.075);
    expect(row1[1].nx).toBeCloseTo(0.925);
  });

  it("centres a lone piece instead of pinning it to the inset", () => {
    expect(placeDen([[item("only")]])[0].nx).toBe(0.5);
  });

  it("keeps rows in their own bands and never off-screen", () => {
    const placed = placeDen([
      Array.from({ length: 7 }, (_, i) => item(`s${i}`)),
      Array.from({ length: 9 }, (_, i) => item(`h${i}`)),
      Array.from({ length: 10 }, (_, i) => item(`a${i}`)),
    ]);
    expect(placed).toHaveLength(26);
    for (const p of placed) {
      expect(p.nx).toBeGreaterThanOrEqual(0);
      expect(p.nx).toBeLessThanOrEqual(1);
      expect(p.ny).toBeGreaterThan(0.1);
      expect(p.ny).toBeLessThan(0.85);
    }
    const band = (row: number) => placed.filter((p) => p.row === row).map((p) => p.ny);
    expect(Math.max(...band(0))).toBeLessThan(Math.min(...band(1)));
    expect(Math.max(...band(1))).toBeLessThan(Math.min(...band(2)));
  });

  it("maps screen fractions to world units the ortho camera agrees with", () => {
    const world = { w: 16, h: 10 };
    expect(toWorld({ nx: 0.5, ny: 0.5 }, world)).toEqual({ x: 0, y: 0 });
    expect(toWorld({ nx: 1, ny: 0 }, world)).toEqual({ x: 8, y: 5 });
    expect(toWorld({ nx: 0, ny: 1 }, world)).toEqual({ x: -8, y: -5 });
  });

  it("shrinks pieces as a row gets busier so they never collide", () => {
    const world = { w: 16, h: 10 };
    const wide = itemScale(4, world);
    const busy = itemScale(12, world);
    expect(busy).toBeLessThan(wide);
    // a 12-piece row must fit inside its cell (diameter 2 × scale)
    expect(busy * 2).toBeLessThanOrEqual(world.w / 12);
  });

  it("draws a photographed treasure the size of the rock beside it", () => {
    // the DOM asks in px and the 3D scene in world units, but it is one rule:
    // a mesh scaled to itemScale spans exactly one itemPx across (diameter 2).
    const world = { w: 16, h: 10 };
    expect(itemScale(9, world) * 2).toBeCloseTo(itemPx(9, world));
    // …and on a phone-shaped shelf with nine rungs in a row, that piece still
    // clears its neighbour instead of overlapping it (the old flat 15% did not)
    const phone = { w: 390, h: 660 };
    const piece = itemPx(9, phone);
    expect(piece).toBeLessThan((phone.w * (1 - 0.075 * 2)) / 8); // centre spacing
    expect(piece).toBeGreaterThan(24); // and is still a thing you can look at
  });
});
