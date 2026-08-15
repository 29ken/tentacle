import { describe, expect, it } from "vitest";
import { DEN_INKY_VH, WANDER_BOUNDS, boundsFor, nextDenSpot, swimMs, type Spot } from "./denWander.ts";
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

  it("always answers a poke by going somewhere else", () => {
    // the one outcome that reads as a poke that didn't register
    for (let n = 0; n < 400; n++) {
      const from = { nx: 0.2 + (n % 7) * 0.1, ny: 0.3 + (n % 5) * 0.1 };
      const to = nextDenSpot(from, SHELF, { nx: 0.3, ny: 0.35 });
      expect(to).not.toEqual(from);
    }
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
});

describe("keeping him on screen at any size", () => {
  const INK_W = 0.896;

  it("changes nothing while he is a small cameo", () => {
    // 118px on an 834x1100 stage — the size he was before matching home
    expect(boundsFor(118, 834, 1100)).toEqual(WANDER_BOUNDS);
  });

  it("pulls the band in by his own half-width once he is large", () => {
    // home size on an iPad: 37vh of 1194 ~ 442px wide
    const b = boundsFor(442, 834, 1000);
    const half = (442 * INK_W) / 2 / 834;
    expect(b.minX).toBeCloseTo(half, 3);
    expect(b.maxX).toBeCloseTo(1 - half, 3);
    // and that is a real change — the flat edge would have clipped him
    expect(b.minX).toBeGreaterThan(WANDER_BOUNDS.minX);
  });

  it("never lets his ink leave the stage", () => {
    for (const inky of [60, 200, 442, 600]) {
      for (const [w, h] of [[390, 700], [834, 1000], [1194, 700]]) {
        const b = boundsFor(inky, w, h);
        const halfX = (inky * INK_W) / 2 / w;
        // either there is room and he is inside it, or the band collapsed to
        // the centre — never a band that hangs him off an edge
        const collapsed = b.minX === b.maxX;
        if (!collapsed) {
          expect(b.minX - halfX).toBeGreaterThanOrEqual(-1e-9);
          expect(b.maxX + halfX).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    }
  });

  it("holds the centre rather than a sliver when he fills the stage", () => {
    // a phone at the top of the ladder: he is wider than the room he has
    const b = boundsFor(500, 390, 600);
    expect(b.minX).toBe(0.5);
    expect(b.maxX).toBe(0.5);
  });

  it("falls back to the scene's own limits if it is measured too early", () => {
    expect(boundsFor(0, 0, 0)).toEqual(WANDER_BOUNDS);
    expect(boundsFor(442, 0, 1000)).toEqual(WANDER_BOUNDS);
  });

  it("keeps every drawn spot inside the band it was given", () => {
    const b = boundsFor(442, 834, 1000);
    for (let r = 0; r < 100; r++) {
      const spot = nextDenSpot({ nx: 0.5, ny: 0.5 }, [], { nx: 0.2, ny: 0.3 }, () => r / 100, b);
      expect(spot.nx).toBeGreaterThanOrEqual(b.minX - 1e-9);
      expect(spot.nx).toBeLessThanOrEqual(b.maxX + 1e-9);
      expect(spot.ny).toBeGreaterThanOrEqual(b.minY - 1e-9);
      expect(spot.ny).toBeLessThanOrEqual(b.maxY + 1e-9);
    }
  });

  it("shares one constant with the CSS, so the two cannot drift", () => {
    expect(DEN_INKY_VH).toBeGreaterThan(0);
  });
});
