import { describe, expect, it } from "vitest";
import { WANDER_BOUNDS, nextDenSpot, restMs, swimMs, type Spot } from "./denWander.ts";
import { placeDen, type DenItem } from "./denLayout.ts";

/** A roll function that walks a scripted list, then repeats the last value. */
function rolls(seq: number[]): () => number {
  let i = 0;
  return () => seq[Math.min(i++, seq.length - 1)];
}

/** A full-ish shelf: three rows of six, placed exactly as the den places them. */
const SHELF = placeDen(
  [0, 1, 2].map((row) =>
    Array.from(
      { length: 6 },
      (_, i): DenItem => ({
        id: `r${row}-${i}`,
        artId: "x",
        kind: "locked",
        seam: 0.5,
        label: "x",
      }),
    ),
  ),
);

const dist = (a: Spot, b: Spot) => Math.hypot(a.nx - b.nx, a.ny - b.ny);

describe("den wander", () => {
  it("stays on the shelf, whatever the rolls", () => {
    const from = { nx: 0.5, ny: 0.5 };
    for (let r = 0; r <= 100; r++) {
      const spot = nextDenSpot(from, SHELF, { nx: 0.2, ny: 0.2 }, rolls([r / 100]));
      expect(spot.nx).toBeGreaterThanOrEqual(WANDER_BOUNDS.minX);
      expect(spot.nx).toBeLessThanOrEqual(WANDER_BOUNDS.maxX);
      expect(spot.ny).toBeGreaterThanOrEqual(WANDER_BOUNDS.minY);
      expect(spot.ny).toBeLessThanOrEqual(WANDER_BOUNDS.maxY);
    }
  });

  it("actually travels — a hop is never a twitch", () => {
    let short = 0;
    for (let n = 0; n < 400; n++) {
      const from = { nx: 0.2 + (n % 7) * 0.1, ny: 0.3 + (n % 5) * 0.1 };
      if (dist(from, nextDenSpot(from, SHELF, null)) < 0.1) short++;
    }
    expect(short).toBe(0);
  });

  it("keeps clear of the treasures", () => {
    let onTop = 0;
    for (let n = 0; n < 400; n++) {
      const spot = nextDenSpot({ nx: 0.5, ny: 0.5 }, SHELF, null);
      // the clearance ellipse is wider than it is tall; this is the box inside it
      if (SHELF.some((it) => Math.abs(spot.nx - it.nx) < 0.06 && Math.abs(spot.ny - it.ny) < 0.05))
        onTop++;
    }
    expect(onTop).toBe(0);
  });

  it("comes home to the nearest shell, but does not live there", () => {
    const home = { nx: 0.3, ny: 0.35 };
    let near = 0;
    for (let n = 0; n < 600; n++) {
      if (dist(nextDenSpot({ nx: 0.7, ny: 0.7 }, [], home), home) < 0.1) near++;
    }
    expect(near).toBeGreaterThan(60); // he does drop by…
    expect(near).toBeLessThan(540); // …and he does leave
  });

  it("roams the whole shelf with no home to hold him", () => {
    const seen = new Set<string>();
    for (let n = 0; n < 400; n++) {
      const s = nextDenSpot({ nx: 0.5, ny: 0.55 }, [], null);
      seen.add(`${s.nx < 0.5 ? "l" : "r"}${s.ny < 0.55 ? "t" : "b"}`);
    }
    expect(seen.size).toBe(4);
  });

  it("takes longer over a longer crossing, within reason", () => {
    const hop = swimMs({ nx: 0.4, ny: 0.5 }, { nx: 0.58, ny: 0.5 });
    const cross = swimMs({ nx: WANDER_BOUNDS.minX, ny: 0.3 }, { nx: WANDER_BOUNDS.maxX, ny: 0.8 });
    expect(hop).toBeLessThan(cross);
    expect(hop).toBeGreaterThanOrEqual(900);
    expect(cross).toBeLessThanOrEqual(3400);
  });

  it("rests between swims", () => {
    expect(restMs(() => 0)).toBeGreaterThan(1000);
    expect(restMs(() => 1)).toBeLessThan(6000);
  });
});
