/**
 * These tests are written against the GUARANTEES, not the implementations, because the
 * failure mode of ink geometry is silent plausibility: a `simplify` that quietly
 * violates its tolerance still returns a stroke-shaped list, and a `hitTest` that
 * measures to vertices still erases every stroke in a casual manual test. So
 * `simplify` is checked by measuring the actual maximum deviation of every discarded
 * point from the surviving polyline rather than by counting points, and `hitTest` has a
 * named regression test for the middle of a long straight segment — the one case where
 * the vertex-distance bug is distinguishable from correct behaviour.
 */
import { describe, expect, it } from "vitest";
import type { Anchor, InkMark, MarkPt } from "./types.ts";
import {
  INK_SIMPLIFY_TOLERANCE,
  SMOOTH_SEGMENTS,
  boundsOf,
  hitTest,
  simplify,
  smooth,
  toPath,
} from "./inkGeom.ts";

const REGION: Anchor = { kind: "region", measure: 4, staff: 1, dx: 0, dy: 0 };

const inkMark = (points: MarkPt[], width = 0): InkMark => ({
  id: "m1",
  anchor: REGION,
  layer: "student",
  at: 0,
  kind: "ink",
  tool: "pen",
  points,
  color: "#000",
  width,
});

/** Point-to-segment distance, written independently of the module under test so a bug
 *  in `distToSegmentSq` cannot validate itself. */
function distToSegment(p: MarkPt, a: MarkPt, b: MarkPt): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

/** Max distance from any point of `original` to the polyline `poly` — the quantity RDP
 *  promises to bound. */
function maxDeviation(original: MarkPt[], poly: MarkPt[]): number {
  let worst = 0;
  for (const p of original) {
    let best = Infinity;
    for (let i = 0; i < poly.length - 1; i++) {
      best = Math.min(best, distToSegment(p, poly[i] as MarkPt, poly[i + 1] as MarkPt));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

/** Deterministic jitter — a seeded LCG, so the compression figure in the report is
 *  reproducible rather than a lucky run of Math.random. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/**
 * A realistic stroke: a slur arc about six staff spaces wide, sampled at pointermove
 * density (420 points) with sub-pixel hand tremor and sensor noise on top. This is the
 * shape the compression claim in the module report is measured against.
 */
function syntheticStroke(): MarkPt[] {
  const rnd = lcg(42);
  const pts: MarkPt[] = [];
  const N = 420;
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    const x = t * 6;
    const y = -Math.sin(t * Math.PI) * 1.5;
    pts.push({
      x: x + (rnd() - 0.5) * 0.03,
      y: y + (rnd() - 0.5) * 0.03,
    });
  }
  return pts;
}

describe("simplify", () => {
  it("preserves both endpoints exactly", () => {
    const pts = syntheticStroke();
    const out = simplify(pts, INK_SIMPLIFY_TOLERANCE);
    expect(out[0]).toEqual(pts[0]);
    expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
  });

  it("keeps every discarded point within the tolerance of the surviving polyline", () => {
    const pts = syntheticStroke();
    for (const tol of [0.02, 0.08, 0.25]) {
      const out = simplify(pts, tol);
      // The real guarantee: measured deviation, not point count.
      expect(maxDeviation(pts, out)).toBeLessThanOrEqual(tol);
    }
  });

  it("compresses a realistic stroke by an order of magnitude", () => {
    const pts = syntheticStroke();
    const out = simplify(pts, INK_SIMPLIFY_TOLERANCE);
    // Floor, not an exact count — this asserts the compression claim survives future
    // implementation changes without pinning the test to today's arithmetic.
    expect(out.length).toBeLessThan(pts.length / 10);
    expect(out.length).toBeGreaterThan(2);
  });

  it("collapses a straight line to its two endpoints", () => {
    const line: MarkPt[] = [];
    for (let i = 0; i <= 50; i++) line.push({ x: i * 0.1, y: i * 0.2 });
    expect(simplify(line, INK_SIMPLIFY_TOLERANCE)).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 10 },
    ]);
  });

  it("collapses an exactly-collinear run even at tolerance 0", () => {
    const line: MarkPt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ];
    expect(simplify(line, 0)).toHaveLength(2);
  });

  // Timeout raised off the 5s default, and the call made ONCE rather than twice. This asserts
  // STACK SAFETY, not speed — the wall time is incidental to what it checks — but the worst case
  // for RDP over 8000 points is slow enough that running it twice put it within a few seconds of
  // the default, so it timed out under nothing worse than a loaded machine running the full suite
  // in parallel. A stack-depth guard that fails when the CPU is busy reports the wrong thing.
  it(
    "does not blow the stack on a long unsimplifiable stroke",
    () => {
      // Worst case for RDP: every point survives, so the recursion depth would be O(n).
      const zigzag: MarkPt[] = [];
      for (let i = 0; i < 8000; i++) zigzag.push({ x: i, y: i % 2 === 0 ? 0 : 10 });
      let out: MarkPt[] = [];
      expect(() => {
        out = simplify(zigzag, 0.5);
      }).not.toThrow();
      expect(out.length).toBeGreaterThan(1000);
    },
    20_000,
  );

  it("handles degenerate input without throwing or emitting NaN", () => {
    expect(simplify([], 0.1)).toEqual([]);
    expect(simplify([{ x: 1, y: 2 }], 0.1)).toEqual([{ x: 1, y: 2 }]);
    // Two identical points are one point, not a zero-length segment.
    expect(simplify([{ x: 1, y: 2 }, { x: 1, y: 2 }], 0.1)).toEqual([{ x: 1, y: 2 }]);
    expect(simplify([{ x: NaN, y: 0 }, { x: 1, y: 1 }], 0.1)).toEqual([{ x: 1, y: 1 }]);
    expect(simplify([{ x: 0, y: Infinity }], 0.1)).toEqual([]);
    // A nonsense tolerance must not discard the stroke.
    const arc = syntheticStroke();
    expect(simplify(arc, NaN).length).toBeGreaterThan(2);
    expect(simplify(arc, -5).length).toBeGreaterThan(2);
  });
});

describe("smooth", () => {
  it("passes exactly through every control point", () => {
    const pts: MarkPt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 2 },
      { x: 3, y: -1 },
      { x: 5, y: 1 },
    ];
    const out = smooth(pts);
    for (const p of pts) {
      const hit = out.some((q) => Math.abs(q.x - p.x) < 1e-9 && Math.abs(q.y - p.y) < 1e-9);
      expect(hit).toBe(true);
    }
    // Control points land at known indices — one input segment per SMOOTH_SEGMENTS steps.
    expect(out[SMOOTH_SEGMENTS]).toEqual(pts[1]);
    expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
  });

  it("produces a denser, finite polyline", () => {
    const pts: MarkPt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 2 },
      { x: 3, y: -1 },
    ];
    const out = smooth(pts);
    expect(out).toHaveLength(1 + (pts.length - 1) * SMOOTH_SEGMENTS);
    for (const p of out) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("bends a corner off the polyline rather than reproducing it", () => {
    const corner: MarkPt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ];
    const out = smooth(corner);
    // If smooth were a no-op resample, every output point would sit on the input polyline.
    expect(maxDeviation(out, corner)).toBeGreaterThan(1e-6);
  });

  it("handles degenerate input", () => {
    expect(smooth([])).toEqual([]);
    expect(smooth([{ x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }]);
    // Two points cannot bend — returned unchanged, not resampled into collinear copies.
    expect(smooth([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ]);
    expect(smooth([{ x: 1, y: 1 }, { x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }]);
    expect(smooth([{ x: NaN, y: NaN }])).toEqual([]);
  });
});

/** Path data must be a valid sequence of one M then only C commands with 6 numbers each. */
const PATH_RE = /^M -?[\d.]+ -?[\d.]+(?: C(?: -?[\d.]+){6})*$/;

describe("toPath", () => {
  it("emits parseable curve data starting with M", () => {
    const d = toPath(simplify(syntheticStroke(), INK_SIMPLIFY_TOLERANCE));
    expect(d.startsWith("M ")).toBe(true);
    expect(d).toMatch(PATH_RE);
    expect(d).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("uses curves, not a polyline of L commands", () => {
    const d = toPath([
      { x: 0, y: 0 },
      { x: 1, y: 2 },
      { x: 3, y: -1 },
    ]);
    expect(d).not.toContain("L");
    expect(d.match(/C/g)).toHaveLength(2);
  });

  it("ends at the final point", () => {
    const pts: MarkPt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 2 },
      { x: 3.5, y: -1.25 },
    ];
    expect(toPath(pts).endsWith("3.5 -1.25")).toBe(true);
  });

  it("rounds away float noise", () => {
    const d = toPath([
      { x: 0.1 + 0.2, y: 0 },
      { x: 1, y: 1 },
    ]);
    expect(d).toContain("0.3");
    expect(d).not.toContain("0.30000000000000004");
  });

  it("handles degenerate input", () => {
    expect(toPath([])).toBe("");
    // A tap is a dot: a zero-length curve, drawable with a round linecap.
    const dot = toPath([{ x: 2, y: 3 }]);
    expect(dot).toMatch(PATH_RE);
    expect(dot.startsWith("M 2 3")).toBe(true);
    expect(toPath([{ x: NaN, y: 0 }])).toBe("");
    expect(toPath([{ x: 1, y: 1 }, { x: 1, y: 1 }])).toMatch(PATH_RE);
  });
});

describe("hitTest", () => {
  /** THE REGRESSION. A long straight stroke has only two vertices, both far from its
   *  middle; a vertex-distance implementation passes every other test here and fails
   *  only this one. */
  it("hits the MIDDLE of a long straight segment", () => {
    const mark = inkMark([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
    expect(hitTest(mark, { x: 50, y: 0 }, 0.5)).toBe(true);
    expect(hitTest(mark, { x: 50, y: 0.4 }, 0.5)).toBe(true);
    expect(hitTest(mark, { x: 73.2, y: -0.25 }, 0.5)).toBe(true);
    // Sanity: the nearest VERTEX is 50 away, so a vertex implementation would need a
    // radius of 50 to pass the assertions above.
    expect(distToSegment({ x: 50, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 0 })).toBe(0);
  });

  it("misses just outside the radius", () => {
    const mark = inkMark([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
    expect(hitTest(mark, { x: 50, y: 0.51 }, 0.5)).toBe(false);
    expect(hitTest(mark, { x: 50, y: 0.5 }, 0.5)).toBe(true);
    // Beyond the ENDS of the segment too — the projection clamp must hold.
    expect(hitTest(mark, { x: -0.6, y: 0 }, 0.5)).toBe(false);
    expect(hitTest(mark, { x: 100.4, y: 0 }, 0.5)).toBe(true);
  });

  it("respects stroke width — a fat highlighter is hit where its ink looks", () => {
    const thin = inkMark([{ x: 0, y: 0 }, { x: 10, y: 0 }], 0);
    const fat = inkMark([{ x: 0, y: 0 }, { x: 10, y: 0 }], 4);
    const p = { x: 5, y: 2.4 };
    expect(hitTest(thin, p, 0.5)).toBe(false);
    // radius 0.5 + half of width 4 = 2.5 >= 2.4
    expect(hitTest(fat, p, 0.5)).toBe(true);
    expect(hitTest(fat, { x: 5, y: 2.6 }, 0.5)).toBe(false);
  });

  it("hits an interior segment of a multi-segment stroke", () => {
    const mark = inkMark([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ]);
    expect(hitTest(mark, { x: 10.2, y: 5 }, 0.5)).toBe(true);
    expect(hitTest(mark, { x: 5, y: 5 }, 0.5)).toBe(false);
  });

  it("is scale-agnostic — the same relative geometry answers the same way", () => {
    const scale = (k: number) =>
      hitTest(inkMark([{ x: 0, y: 0 }, { x: 100 * k, y: 0 }], 2 * k), { x: 50 * k, y: 1.4 * k }, 0.5 * k);
    expect(scale(1)).toBe(scale(0.01));
    expect(scale(1)).toBe(scale(1000));
  });

  it("handles degenerate input", () => {
    expect(hitTest(inkMark([]), { x: 0, y: 0 }, 1)).toBe(false);
    // A one-point stroke (a tap) is still erasable.
    expect(hitTest(inkMark([{ x: 5, y: 5 }]), { x: 5.5, y: 5 }, 1)).toBe(true);
    expect(hitTest(inkMark([{ x: 5, y: 5 }]), { x: 7, y: 5 }, 1)).toBe(false);
    // Two identical points collapse to that point rather than a zero-length segment.
    expect(hitTest(inkMark([{ x: 5, y: 5 }, { x: 5, y: 5 }]), { x: 5.5, y: 5 }, 1)).toBe(true);
    expect(hitTest(inkMark([{ x: NaN, y: 0 }]), { x: 0, y: 0 }, 1)).toBe(false);
    expect(hitTest(inkMark([{ x: 0, y: 0 }, { x: 1, y: 0 }]), { x: NaN, y: 0 }, 1)).toBe(false);
    // A nonsense radius must not erase everything it is asked about.
    expect(hitTest(inkMark([{ x: 0, y: 0 }, { x: 1, y: 0 }]), { x: 50, y: 50 }, NaN)).toBe(false);
    expect(hitTest(inkMark([{ x: 0, y: 0 }, { x: 1, y: 0 }]), { x: 50, y: 50 }, -1)).toBe(false);
    // Exact-zero radius on the line itself still hits.
    expect(hitTest(inkMark([{ x: 0, y: 0 }, { x: 10, y: 0 }]), { x: 5, y: 0 }, 0)).toBe(true);
  });
});

describe("boundsOf", () => {
  it("covers a stroke including negative coordinates", () => {
    expect(
      boundsOf([
        { x: -3, y: -2 },
        { x: 4, y: -8 },
        { x: 0, y: 1 },
      ]),
    ).toEqual({ x: -3, y: -8, w: 7, h: 9 });
  });

  it("gives a zero-size box for a single point", () => {
    expect(boundsOf([{ x: 2, y: -5 }])).toEqual({ x: 2, y: -5, w: 0, h: 0 });
  });

  it("gives a zero box at the origin — not an infinite one — for empty input", () => {
    // An infinite box would intersect every broad-phase query and become un-skippable.
    expect(boundsOf([])).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(boundsOf([{ x: NaN, y: NaN }, { x: 0, y: Infinity }])).toEqual({
      x: 0,
      y: 0,
      w: 0,
      h: 0,
    });
  });

  it("ignores non-finite points but keeps the finite ones", () => {
    expect(boundsOf([{ x: 1, y: 1 }, { x: NaN, y: 99 }, { x: 3, y: 5 }])).toEqual({
      x: 1,
      y: 1,
      w: 2,
      h: 4,
    });
  });

  it("does not blow the stack on a long stroke", () => {
    const long: MarkPt[] = [];
    for (let i = 0; i < 200000; i++) long.push({ x: i, y: -i });
    expect(() => boundsOf(long)).not.toThrow();
    expect(boundsOf(long).w).toBe(199999);
  });
});
