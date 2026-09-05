/**
 * The fountain pen: turning a pressure-varying pointer stream into a FILLED, variable-width
 * stroke outline.
 *
 * WHY A FILLED OUTLINE, not a stroked centreline. The ball pen (and the highlighter) render as a
 * single `<path>` with one `stroke-width` — constant along the whole line, which is exactly what a
 * ballpoint looks like. A fountain nib does not: it lays down more ink where the hand presses and
 * tapers to nothing at the lift, so its width changes point to point. SVG cannot vary a stroke's
 * width along its length, so a fountain stroke is drawn as a closed polygon that hugs the
 * centreline `halfWidth` to each side and is FILLED — one `<path fill>` instead of a stroked one.
 * The same outline string drives the live preview, the committed mark and the PDF export, so the
 * three cannot drift.
 *
 * WHY IT IS A PURE, TESTED MODULE. The offsetting maths (per-point tangent → normal → left/right
 * offset → stitch into one ring) fails silently the same way the rest of `inkGeom` does — a bad
 * normal at a hairpin turns the stroke inside-out into a bowtie, a NaN pressure collapses the ring
 * to a line, and none of it throws; the ink just looks wrong in a saved document. There is no
 * jsdom here and `pointerType:"pen"` with real pressure cannot be synthesised without an actual
 * Pencil, so the arithmetic lives where vitest can pin it and the component keeps only the DOM
 * write. Everything is UNITLESS, like `inkGeom`: points and `baseWidth` are in the anchor's own
 * units (normalised 0..1 for a pixel page), so nothing here mentions pixels.
 */
import type { MarkPt } from "./types.ts";

/**
 * How raw pointer pressure (0..1) maps to a fraction of the stroke's base width.
 *
 * Never 0 at the low end and never 1 at rest: a Pencil reports ~0.15–0.3 for a normal touch and
 * approaches 1 only when actively leaned on, so mapping [0,1] linearly would make ordinary writing
 * hairline and only a hard press look "normal". The floor keeps a light stroke visible (a fountain
 * line thins but does not vanish mid-word) and the ceiling lets a deliberate press swell to ~1.7×
 * the base — enough to read as pressure without the line ballooning. Tunable; it is the whole feel
 * of the pen.
 */
export const FOUNTAIN_MIN_WIDTH = 0.4;
export const FOUNTAIN_MAX_WIDTH = 1.7;

/** Sub-segments emitted per input segment when densifying the centreline for the outline. */
const OUTLINE_SEGMENTS = 6;
const OUTLINE_DECIMALS = 3;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * The press assumed whenever there is no real one to read.
 *
 * Three callers need it and must agree, or the nib changes width for reasons the hand did not
 * ask for: a finger or mouse reports pressure 0 and would otherwise draw a hairline forever
 * (`PdfReader.pressureOf`); a non-finite sample has to fall back to something (`pressureToWidth`);
 * and the HOVER preview has no pressure at all yet, because the tip has not touched the glass —
 * so the disc it shows is the width this press would draw (`hoverCursor`).
 */
export const FOUNTAIN_FALLBACK_PRESSURE = 0.5;

/** Width multiplier for a pressure sample. A non-finite pressure falls back to a mid stroke. */
export const pressureToWidth = (pressure: number): number => {
  const p = Number.isFinite(pressure) ? clamp01(pressure) : FOUNTAIN_FALLBACK_PRESSURE;
  return FOUNTAIN_MIN_WIDTH + (FOUNTAIN_MAX_WIDTH - FOUNTAIN_MIN_WIDTH) * p;
};

/**
 * Simplify a fountain stroke — points AND their pressures IN LOCKSTEP.
 *
 * `inkGeom.simplify` drops points by geometry and returns fresh `{x,y}` objects, which loses the
 * mapping back to each point's pressure — so a fountain stroke, which stores a pressure per point,
 * cannot reuse it. This runs the same Ramer-Douglas-Peucker over the paired stream and subsamples
 * both arrays by the SAME kept indices, so the surviving points keep the pressure that was recorded
 * under them. Iterative for the same reason `inkGeom` is: a genuine scribble keeps every point and
 * would recurse once per point. `tolerance` is in the points' own units, like `inkGeom`.
 */
export const simplifyStroke = (
  points: readonly MarkPt[],
  pressures: readonly number[],
  tolerance: number,
): { points: MarkPt[]; pressures: number[] } => {
  // Sanitise the PAIR together: drop non-finite and exact duplicates, carrying pressure.
  const xs: number[] = [];
  const ys: number[] = [];
  const ps: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const n = xs.length;
    if (n > 0 && xs[n - 1] === p.x && ys[n - 1] === p.y) continue;
    xs.push(p.x);
    ys.push(p.y);
    const pr = pressures[i];
    ps.push(Number.isFinite(pr) ? clamp01(pr as number) : 0.5);
  }
  const n = xs.length;
  const pack = (idx: number[]): { points: MarkPt[]; pressures: number[] } => ({
    points: idx.map((i) => ({ x: xs[i] as number, y: ys[i] as number })),
    pressures: idx.map((i) => ps[i] as number),
  });
  if (n <= 2) return pack([...Array(n).keys()]);

  const tol = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0;
  const tolSq = tol * tol;
  const keep = new Array<boolean>(n).fill(false);
  keep[0] = true;
  keep[n - 1] = true;

  const distSq = (i: number, a: number, b: number): number => {
    const vx = (xs[b] as number) - (xs[a] as number);
    const vy = (ys[b] as number) - (ys[a] as number);
    const len2 = vx * vx + vy * vy;
    const px = (xs[i] as number) - (xs[a] as number);
    const py = (ys[i] as number) - (ys[a] as number);
    if (len2 === 0) return px * px + py * py;
    let t = (px * vx + py * vy) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = px - t * vx;
    const dy = py - t * vy;
    return dx * dx + dy * dy;
  };

  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const span = stack.pop();
    if (!span) break;
    const [first, last] = span;
    if (last <= first + 1) continue;
    let worst = -1;
    let worstSq = 0;
    for (let i = first + 1; i < last; i += 1) {
      const d = distSq(i, first, last);
      if (d > worstSq) {
        worstSq = d;
        worst = i;
      }
    }
    if (worst >= 0 && worstSq > tolSq) {
      keep[worst] = true;
      stack.push([first, worst], [worst, last]);
    }
  }

  const idx: number[] = [];
  for (let i = 0; i < n; i += 1) if (keep[i]) idx.push(i);
  return pack(idx);
};

const fmt = (n: number): string => {
  const f = 10 ** OUTLINE_DECIMALS;
  const r = Math.round(n * f) / f;
  return String(r === 0 ? 0 : r);
};

interface DensePt {
  x: number;
  y: number;
  /** Half of the stroke width AT this point, in the same units as x/y. */
  hw: number;
}

/**
 * Drop non-finite points, collapse exact duplicates, and pair each surviving point with its
 * pressure-derived HALF width. Mirrors `inkGeom.sanitise` so the fountain path degrades the same
 * way the centreline one does. `pressures` is read positionally; a missing entry reads as mid.
 */
const prepare = (points: readonly MarkPt[], pressures: readonly number[], baseWidth: number): DensePt[] => {
  const half = (Number.isFinite(baseWidth) && baseWidth > 0 ? baseWidth : 0) / 2;
  const out: DensePt[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = out[out.length - 1];
    const hw = half * pressureToWidth(pressures[i] ?? 0.5);
    if (prev && prev.x === p.x && prev.y === p.y) {
      // A rest sample: keep the LARGER half-width so a pressed pause still swells.
      if (hw > prev.hw) prev.hw = hw;
      continue;
    }
    out.push({ x: p.x, y: p.y, hw });
  }
  return out;
};

/** Linear densify: insert OUTLINE_SEGMENTS-1 points along each segment, interpolating width too.
 *  Straight infill is enough — the outline is filled, and at pointer density the facets are far
 *  below the stroke width. Kept simple on purpose; a spline here buys nothing a fill would show. */
const densify = (pts: DensePt[]): DensePt[] => {
  if (pts.length <= 1) return pts;
  const out: DensePt[] = [pts[0] as DensePt];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i] as DensePt;
    const b = pts[i + 1] as DensePt;
    for (let s = 1; s <= OUTLINE_SEGMENTS; s += 1) {
      const t = s / OUTLINE_SEGMENTS;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, hw: a.hw + (b.hw - a.hw) * t });
    }
  }
  return out;
};

/** Unit tangent at point i of a polyline, from its neighbours (single segment at the ends). */
const tangentAt = (pts: DensePt[], i: number): { x: number; y: number } => {
  const a = pts[i - 1] ?? pts[i];
  const b = pts[i + 1] ?? pts[i];
  const dx = (b as DensePt).x - (a as DensePt).x;
  const dy = (b as DensePt).y - (a as DensePt).y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return { x: 1, y: 0 };
  return { x: dx / len, y: dy / len };
};

/**
 * The FILLED outline path for a pressure-varying stroke: `M …left… L …right(reversed)… Z`.
 *
 * Walk the centreline offsetting each point by its half-width along the normal (the tangent turned
 * 90°) to build the LEFT edge, then walk back down the RIGHT edge, and close. Because the ends
 * carry the lift/land pressure (near zero), the ring naturally tapers to a point at each end — the
 * fountain look — with no special-cased cap.
 *
 * Degenerates safely: an empty stroke yields "" (nothing), and a single point (a tap) yields a
 * tiny filled diamond so a dotted `i` still marks the page.
 */
/**
 * The closed polygon (a "ring") that outlines the variable-width stroke, as POINTS.
 *
 * Both renderers build from this: SVG turns it into a `d` string (`fountainOutline`), canvas fills
 * it point by point (the PDF export). Sharing the ring is what keeps the exported stroke identical
 * to the one on screen. Empty for a stroke with no drawable points.
 */
export const fountainRing = (
  points: readonly MarkPt[],
  pressures: readonly number[],
  baseWidth: number,
): MarkPt[] => {
  const dense = densify(prepare(points, pressures, baseWidth));
  const first = dense[0];
  if (!first) return [];

  if (dense.length === 1) {
    const r = Math.max(first.hw, 0.0001);
    // A small diamond around the point — a dot, sized by the tap's pressure.
    return [
      { x: first.x - r, y: first.y },
      { x: first.x, y: first.y - r },
      { x: first.x + r, y: first.y },
      { x: first.x, y: first.y + r },
    ];
  }

  const left: MarkPt[] = [];
  const right: MarkPt[] = [];
  for (let i = 0; i < dense.length; i += 1) {
    const pt = dense[i] as DensePt;
    const t = tangentAt(dense, i);
    // Normal = tangent rotated +90°.
    const nx = -t.y;
    const ny = t.x;
    left.push({ x: pt.x + nx * pt.hw, y: pt.y + ny * pt.hw });
    right.push({ x: pt.x - nx * pt.hw, y: pt.y - ny * pt.hw });
  }
  right.reverse();
  return [...left, ...right];
};

/**
 * The FILLED outline path (`M …left… L …right(reversed)… Z`) for a pressure-varying stroke.
 *
 * Because the ends carry the lift/land pressure (near zero), the ring naturally tapers to a point
 * at each end — the fountain look — with no special-cased cap. Degenerates safely: empty → "".
 */
export const fountainOutline = (
  points: readonly MarkPt[],
  pressures: readonly number[],
  baseWidth: number,
): string => {
  const ring = fountainRing(points, pressures, baseWidth);
  if (ring.length === 0) return "";
  return `M ${ring.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join(" L ")} Z`;
};
