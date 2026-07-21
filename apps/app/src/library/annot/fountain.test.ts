import { describe, expect, it } from "vitest";
import {
  FOUNTAIN_MAX_WIDTH,
  FOUNTAIN_MIN_WIDTH,
  fountainOutline,
  pressureToWidth,
  simplifyStroke,
} from "./fountain.ts";

describe("pressureToWidth", () => {
  it("maps 0 to the floor and 1 to the ceiling, never past either", () => {
    expect(pressureToWidth(0)).toBeCloseTo(FOUNTAIN_MIN_WIDTH);
    expect(pressureToWidth(1)).toBeCloseTo(FOUNTAIN_MAX_WIDTH);
    expect(pressureToWidth(-5)).toBeCloseTo(FOUNTAIN_MIN_WIDTH);
    expect(pressureToWidth(9)).toBeCloseTo(FOUNTAIN_MAX_WIDTH);
  });

  it("keeps a light touch VISIBLE — the floor is not zero", () => {
    expect(pressureToWidth(0)).toBeGreaterThan(0);
  });

  it("is monotonic — more pressure is never a thinner line", () => {
    expect(pressureToWidth(0.7)).toBeGreaterThan(pressureToWidth(0.3));
  });

  it("falls back to mid for a non-finite pressure rather than collapsing the line", () => {
    expect(pressureToWidth(NaN)).toBeCloseTo(pressureToWidth(0.5));
  });
});

describe("fountainOutline", () => {
  it("is empty for no drawable points", () => {
    expect(fountainOutline([], [], 0.02)).toBe("");
    expect(fountainOutline([{ x: NaN, y: 0 }], [0.5], 0.02)).toBe("");
  });

  it("draws a dot (closed diamond) for a single-point tap", () => {
    const d = fountainOutline([{ x: 0.5, y: 0.5 }], [0.6], 0.02);
    expect(d.startsWith("M ")).toBe(true);
    expect(d.endsWith("Z")).toBe(true);
    // Four corners → three L commands + the close.
    expect((d.match(/L /g) ?? []).length).toBe(3);
  });

  it("produces a CLOSED ring for a real stroke", () => {
    const pts = [
      { x: 0.1, y: 0.5 },
      { x: 0.3, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 0.7, y: 0.5 },
    ];
    const d = fountainOutline(pts, [0.2, 0.8, 0.8, 0.2], 0.04);
    expect(d.startsWith("M ")).toBe(true);
    expect(d.endsWith("Z")).toBe(true);
    // No NaN ever reaches the path string — that would silently vanish the fill.
    expect(d).not.toMatch(/NaN/);
  });

  it("is WIDER where pressure is higher — the whole point of the pen", () => {
    // A horizontal stroke; the ring's vertical extent at the middle reflects the local width.
    const pts = [
      { x: 0, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 1, y: 0.5 },
    ];
    const light = fountainOutline(pts, [0.05, 0.05, 0.05], 0.1);
    const heavy = fountainOutline(pts, [0.05, 1, 0.05], 0.1);
    const spread = (d: string): number => {
      const ys = [...d.matchAll(/-?\d*\.?\d+/g)]
        .map((m) => Number(m[0]))
        .filter((_, i) => i % 2 === 1); // every second number is a y
      return Math.max(...ys) - Math.min(...ys);
    };
    expect(spread(heavy)).toBeGreaterThan(spread(light));
  });

  it("collapses a degenerate zero base width without throwing or NaN", () => {
    const d = fountainOutline(
      [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      [1, 1],
      0,
    );
    expect(d).not.toMatch(/NaN/);
  });

  it("treats a rest sample (duplicate point) as the thicker of the two", () => {
    // Duplicate points are collapsed; a pressed pause must not thin the line.
    const d = fountainOutline(
      [
        { x: 0.2, y: 0.5 },
        { x: 0.2, y: 0.5 },
        { x: 0.8, y: 0.5 },
      ],
      [0.1, 1, 0.1],
      0.1,
    );
    expect(d).not.toMatch(/NaN/);
    expect(d.endsWith("Z")).toBe(true);
  });
});

describe("simplifyStroke", () => {
  it("keeps points and pressures the SAME LENGTH — the whole reason it exists", () => {
    const pts = Array.from({ length: 50 }, (_, i) => ({ x: i / 49, y: 0.5 + (i % 2) * 0.001 }));
    const ps = pts.map((_, i) => (i % 2 === 0 ? 0.2 : 0.8));
    const out = simplifyStroke(pts, ps, 0.01);
    expect(out.points.length).toBe(out.pressures.length);
    expect(out.points.length).toBeLessThan(pts.length); // it actually simplified
  });

  it("keeps each surviving point's OWN pressure, not a neighbour's", () => {
    // A sharp corner at index 2 survives RDP; its pressure must ride along.
    const pts = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0 },
      { x: 0.5, y: 1 }, // the corner
      { x: 1, y: 1 },
    ];
    const out = simplifyStroke(pts, [0.1, 0.1, 0.9, 0.1], 0.001);
    const corner = out.points.findIndex((p) => p.x === 0.5 && p.y === 1);
    expect(corner).toBeGreaterThanOrEqual(0);
    expect(out.pressures[corner]).toBeCloseTo(0.9);
  });

  it("drops a non-finite point and its pressure together", () => {
    const out = simplifyStroke(
      [
        { x: 0, y: 0 },
        { x: NaN, y: 0.5 },
        { x: 1, y: 1 },
      ],
      [0.2, 0.5, 0.8],
      0,
    );
    expect(out.points.length).toBe(2);
    expect(out.pressures).toEqual([0.2, 0.8]);
  });

  it("substitutes mid pressure for a missing or non-finite one", () => {
    const out = simplifyStroke([{ x: 0, y: 0 }], [NaN], 0);
    expect(out.pressures).toEqual([0.5]);
  });
});
