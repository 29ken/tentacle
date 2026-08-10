/**
 * The geometry under freehand ink: compress a pointer stream, draw it as a curve, and
 * decide which stroke the eraser is touching.
 *
 * WHY THIS IS A SEPARATE PURE MODULE: all three jobs are arithmetic over a point list,
 * and all three are the kind of arithmetic that fails silently. A too-aggressive
 * `simplify` rounds a slur into a triangle and nobody notices until a document is
 * already saved that way; a `hitTest` that measures to VERTICES instead of SEGMENTS
 * still erases short scribbles perfectly and simply refuses to erase the middle of a
 * long line, which reads as "the eraser is flaky" rather than as a bug. Neither shows
 * up in a component test even if we could write one. So the risky arithmetic lives
 * here where node + vitest can pin it down, and the annotation layer is left holding
 * only pointer events and an SVG element.
 *
 * EVERYTHING HERE IS UNITLESS. `InkMark.points` are already in the anchor's own units —
 * staff-space for note/region anchors, normalised 0..1 for pixel anchors — precisely so
 * that nothing downstream has to know the zoom. This module therefore never mentions
 * pixels, and callers must convert the eraser position and radius into the anchor's
 * units before calling `hitTest` rather than expecting a pixel threshold to work. That
 * is the whole point of the anchor design in `types.ts`: `ScoreView` re-lays-out on
 * every zoom, so any number that survives a zoom must be expressed in engraving units.
 *
 * DEGENERATE INPUT IS EXPECTED, NOT EXCEPTIONAL. A tap produces a one-point stroke; a
 * pointermove stream repeats the same coordinate whenever the finger rests; and a
 * NaN can arrive from a coordinate transform that divided by a zero zoom during a
 * layout transition. Every entry point sanitises rather than trusting its caller,
 * because the alternative is a NaN reaching the SVG `d` attribute, where it does not
 * throw — it just makes the stroke, and sometimes the whole path element, vanish.
 */
import type { InkMark, MarkPt } from "./types.ts";

/**
 * Default simplification tolerance, in STAFF-SPACE units (1 = one staff line gap).
 *
 * This is a legibility judgement, not a technical constant, which is why it is named
 * and exported rather than buried in a call site. 0.08 staff-space is roughly a tenth
 * of the gap between two staff lines — below the width of the pen stroke itself, so the
 * simplified path cannot visibly depart from what the user drew, while still discarding
 * the dense clusters of near-identical samples a slow-moving finger emits. Raise it and
 * hand-drawn slurs start to look faceted; lower it and documents grow without the user
 * being able to see any difference.
 *
 * Pixel-anchored ink (normalised 0..1 units) needs its own much smaller value — a
 * caller working in that space should scale this by the page's staff-space-per-unit,
 * not reuse the number.
 */
export const INK_SIMPLIFY_TOLERANCE = 0.08;

/**
 * Straight sub-segments emitted per input segment by `smooth`.
 *
 * `smooth` exists for consumers that need a POLYLINE approximating the drawn curve;
 * rendering does not use it (`toPath` emits exact Béziers instead). After `simplify` at
 * the tolerance above, one segment spans a fraction of a staff line gap, so 8 pieces put
 * the polyline well inside the stroke width of the curve it approximates. Higher just
 * multiplies array length for sub-visual gains.
 */
export const SMOOTH_SEGMENTS = 8;

/**
 * Decimal places kept in `toPath` output.
 *
 * Path data is stored and re-serialised, so trailing float noise is pure document
 * weight — `0.30000000000000004` is 19 characters describing a position 1e-17 staff
 * spaces from `0.3`. Three decimals resolve a thousandth of a staff line gap, far below
 * any display's ability to show it.
 */
const PATH_DECIMALS = 3;

/**
 * Catmull-Rom → cubic Bézier tangent scale.
 *
 * 1/6 is the exact conversion for the uniform (centripetal alpha = 0) Catmull-Rom
 * spline: it reproduces that spline as Béziers rather than approximating it. It is
 * written as a constant only because a reader who does not recognise 1/6 would
 * otherwise have to derive it to be sure it was not a hand-tuned smoothing knob.
 */
const CR_TANGENT = 1 / 6;

const isFinitePt = (p: MarkPt | null | undefined): p is MarkPt =>
  p !== undefined && p !== null && Number.isFinite(p.x) && Number.isFinite(p.y);

/**
 * Drop non-finite points and collapse consecutive exact duplicates.
 *
 * The duplicate collapse is not cosmetic. Pointer streams re-fire at an unchanged
 * coordinate whenever the finger pauses, and a zero-length segment has no direction:
 * it contributes a zero tangent to the spline (a visible flat spot) and a degenerate
 * denominator to every distance routine. Removing them up front means the rest of this
 * module can assume consecutive points differ.
 */
function sanitise(points: MarkPt[]): MarkPt[] {
  const out: MarkPt[] = [];
  for (const p of points) {
    if (!isFinitePt(p)) continue;
    const last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y) continue;
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

/**
 * Squared distance from `p` to the SEGMENT ab — not to the infinite line through ab,
 * and not to a or b.
 *
 * This function is the one the eraser stands on. Measuring to the nearest VERTEX is the
 * classic bug in this code: it behaves identically on the dense, wiggly strokes that
 * dominate testing and fails only on long straight ones, where the nearest vertex to a
 * point in the middle can be arbitrarily far away. Squared because every caller compares
 * against a threshold, and skipping the square root inside the per-segment loop keeps a
 * drag-erase over a page of ink cheap.
 *
 * The `len2 === 0` branch is reachable despite `sanitise` — callers may pass a raw
 * `InkMark.points` that was stored before sanitising, or a one-point stroke.
 */
function distToSegmentSq(p: MarkPt, a: MarkPt, b: MarkPt): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 === 0) {
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    return dx * dx + dy * dy;
  }
  // Projection parameter, CLAMPED to [0,1] — this clamp is what makes it a segment.
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = p.x - (a.x + t * vx);
  const dy = p.y - (a.y + t * vy);
  return dx * dx + dy * dy;
}

/**
 * Ramer-Douglas-Peucker: keep the fewest points whose polyline stays within `tolerance`
 * of the original everywhere.
 *
 * A single stroke at 120Hz pointermove is several hundred points, most of them
 * describing a straight run the user perceives as one line. Storing them raw bloats
 * `MarkDoc` (which is synced and re-serialised on every `rev`) and makes redraw scale
 * with sampling rate rather than with drawn content. RDP is the right algorithm here
 * because its guarantee is stated in the units the user cares about — maximum DEVIATION,
 * not point count — so the tolerance can be argued about visually (see
 * `INK_SIMPLIFY_TOLERANCE`) instead of tuned until it looks fine.
 *
 * Endpoints are preserved by construction, which matters: a stroke that started or
 * ended somewhere slightly different from where the user lifted the pen is a worse
 * error than a slightly faceted middle.
 *
 * Iterative, not recursive. The worst case for RDP — a stroke where every point is
 * kept, i.e. a genuine scribble, which is exactly what this audience draws — recurses
 * once per point, and a several-thousand-point stroke from a long drag would put a
 * blown stack on the drawing path.
 */
export function simplify(points: MarkPt[], tolerance: number): MarkPt[] {
  const pts = sanitise(points);
  if (pts.length <= 2) return pts;

  // A non-finite or negative tolerance means the caller's own maths went wrong; treat it
  // as "remove only exactly-redundant points" rather than silently discarding the stroke.
  const tol = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0;
  const tolSq = tol * tol;

  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = true;
  keep[pts.length - 1] = true;

  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const span = stack.pop();
    if (!span) break;
    const [first, last] = span;
    if (last <= first + 1) continue;

    const a = pts[first];
    const b = pts[last];
    if (!a || !b) continue;

    let worst = -1;
    let worstDistSq = 0;
    for (let i = first + 1; i < last; i++) {
      const p = pts[i];
      if (!p) continue;
      const dSq = distToSegmentSq(p, a, b);
      if (dSq > worstDistSq) {
        worstDistSq = dSq;
        worst = i;
      }
    }

    // Strictly greater, so a tolerance of 0 still collapses exactly-collinear runs.
    if (worst >= 0 && worstDistSq > tolSq) {
      keep[worst] = true;
      stack.push([first, worst], [worst, last]);
    }
  }

  const out: MarkPt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (keep[i] && p) out.push(p);
  }
  return out;
}

/** Catmull-Rom neighbours for the segment i → i+1, with endpoints duplicated so the
 *  first and last segments get a defined tangent instead of being special-cased. */
function neighbours(pts: MarkPt[], i: number): [MarkPt, MarkPt, MarkPt, MarkPt] {
  const p1 = pts[i] as MarkPt;
  const p2 = pts[i + 1] as MarkPt;
  const p0 = pts[i - 1] ?? p1;
  const p3 = pts[i + 2] ?? p2;
  return [p0, p1, p2, p3];
}

/**
 * Resample a stroke as a uniform Catmull-Rom spline through its own points.
 *
 * Catmull-Rom is chosen over a smoothing filter (Bézier fitting, moving average, Chaikin)
 * for one reason: it INTERPOLATES. Every input point lies on the output curve, so
 * smoothing cannot move ink away from where the user put it — after `simplify` has
 * already been given a deviation budget, a second stage that adds its own unbounded
 * error would make the total error impossible to reason about. The cost is that
 * Catmull-Rom can overshoot on a hairpin turn, which for ink reads as a natural pen
 * flick and for a filter would have read as a wobble.
 *
 * Returns a POLYLINE. Rendering does not need it — `toPath` emits the same curve exactly,
 * as Béziers — so this is for consumers that must reason about the drawn shape
 * numerically. Two points cannot bend, so they are returned unchanged rather than
 * resampled into 8 collinear copies.
 */
export function smooth(points: MarkPt[]): MarkPt[] {
  const pts = sanitise(points);
  if (pts.length <= 2) return pts;

  const out: MarkPt[] = [pts[0] as MarkPt];
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = neighbours(pts, i);
    for (let s = 1; s <= SMOOTH_SEGMENTS; s++) {
      const t = s / SMOOTH_SEGMENTS;
      const t2 = t * t;
      const t3 = t2 * t;
      // Uniform Catmull-Rom basis. At t=1 this evaluates exactly to p2, which is what
      // makes the "passes through its control points" guarantee exact, not approximate.
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      out.push({ x, y });
    }
  }
  return out;
}

const fmt = (n: number): string => {
  const factor = 10 ** PATH_DECIMALS;
  const r = Math.round(n * factor) / factor;
  // `-0` serialises as "-0", which is legal but noisy in stored documents.
  return String(r === 0 ? 0 : r);
};

/**
 * SVG path data for a stroke, as CUBIC CURVES.
 *
 * A polyline of `L` commands is the obvious implementation and it is why hand-drawn
 * annotation in other apps looks faceted: at drawing speed the pointer samples far
 * apart, and after `simplify` deliberately removes more, straight joins between the
 * survivors are plainly visible. The Catmull-Rom → Bézier conversion here is exact, so
 * the rendered path and `smooth`'s polyline describe the same curve; the renderer gets
 * the analytic version for free because SVG can evaluate it, and only code that needs
 * numbers pays for `smooth`.
 *
 * Degenerate strokes still produce something drawable rather than nothing. A single
 * point emits a zero-length curve, which with `stroke-linecap: round` renders as the DOT
 * the user was trying to make — returning "" instead would make taps silently fail to
 * draw, and the stroke would only appear once the finger moved.
 */
export function toPath(points: MarkPt[]): string {
  const pts = sanitise(points);
  const first = pts[0];
  if (!first) return "";

  const head = `M ${fmt(first.x)} ${fmt(first.y)}`;
  if (pts.length === 1) return `${head} C ${fmt(first.x)} ${fmt(first.y)} ${fmt(first.x)} ${fmt(first.y)} ${fmt(first.x)} ${fmt(first.y)}`;

  let d = head;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = neighbours(pts, i);
    const c1x = p1.x + (p2.x - p0.x) * CR_TANGENT;
    const c1y = p1.y + (p2.y - p0.y) * CR_TANGENT;
    const c2x = p2.x - (p3.x - p1.x) * CR_TANGENT;
    const c2y = p2.y - (p3.y - p1.y) * CR_TANGENT;
    d += ` C ${fmt(c1x)} ${fmt(c1y)} ${fmt(c2x)} ${fmt(c2y)} ${fmt(p2.x)} ${fmt(p2.y)}`;
  }
  return d;
}

/**
 * Is `p` within `radius` of this stroke?
 *
 * This powers OBJECT-LEVEL ERASE: the caller asks each mark in turn and deletes whole
 * marks that answer yes. That behaviour is the specific complaint about annotation
 * elsewhere — a whole-PAGE or whole-LAYER eraser nukes work the user wanted to keep,
 * and a pixel eraser leaves crumbs of a fingering behind and forces a second, more
 * careful pass. For the edits this audience actually makes (a 2 that should be a 3, a
 * bowing that reverses), one stroke is one intention, so one stroke is the right unit
 * to delete.
 *
 * WHAT IS GUARANTEED, precisely:
 *   - Distance is measured to the stroke's SEGMENTS, so the middle of a long straight
 *     line is hit. Measuring to vertices instead is the bug this exists to prevent.
 *   - The stroke's drawn WIDTH counts. A highlighter is visually fat, so the ink the
 *     user sees extends `width/2` either side of the centreline; erasing must respond
 *     where the ink LOOKS like it is, not where its mathematical spine is.
 *   - `radius` and `p` are in the anchor's units, like `points`. There is no pixel
 *     fallback, deliberately — a caller who forgets to convert gets an obviously dead
 *     eraser rather than one that works only at 100% zoom.
 *
 * Tested against the STORED polyline, not the rendered spline. They differ by at most
 * the order of the simplify tolerance (a fraction of a staff line gap) whereas a finger
 * radius is several staff spaces, so the discrepancy is far below the precision of the
 * gesture producing it — and paying for a spline evaluation per mark per pointermove
 * during a drag-erase would not buy a single differently-erased stroke.
 */
export function hitTest(mark: InkMark, p: MarkPt, radius: number): boolean {
  if (!isFinitePt(p)) return false;
  const pts = sanitise(mark.points);
  if (pts.length === 0) return false;

  const r = Number.isFinite(radius) && radius > 0 ? radius : 0;
  const halfWidth = Number.isFinite(mark.width) && mark.width > 0 ? mark.width / 2 : 0;
  const threshold = r + halfWidth;
  const thresholdSq = threshold * threshold;

  const first = pts[0] as MarkPt;
  if (pts.length === 1) return distToSegmentSq(p, first, first) <= thresholdSq;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i] as MarkPt;
    const b = pts[i + 1] as MarkPt;
    if (distToSegmentSq(p, a, b) <= thresholdSq) return true;
  }
  return false;
}

// --- precision erase ---------------------------------------------------------

/**
 * A position ON a polyline: vertex `index`, plus `t` in [0,1] toward `index + 1`.
 *
 * WHY POSITIONS AND NOT POINTS. `erasePolyline` has to cut a stroke somewhere BETWEEN two
 * stored samples, and a fountain stroke carries a second channel — `pressures` — that is
 * aligned with `points` one-to-one. Handing back bare coordinates would leave the caller
 * unable to say what the pressure is at a cut, so it would have to re-derive the cut's
 * parameter by inverse-lerping the coordinates it was given: arithmetic that is exact in
 * theory and drifts in practice. A position says where the cut is once, and every channel
 * is read at it with the same two indices and the same `t`.
 *
 * `t === 0` means exactly the vertex, which is what an untouched vertex always carries, so
 * a run that crosses no cut is a plain list of `{index, t: 0}`.
 */
export interface PolyPos {
  index: number;
  t: number;
}

/** The point a `PolyPos` names. `index` past the end clamps to the last vertex rather than
 *  returning NaN — a run is built from the same array it is read against, so this is a
 *  guard against a caller's bug, not an expected path. */
export function pointAtPos(points: readonly MarkPt[], pos: PolyPos): MarkPt {
  const a = points[pos.index] ?? points[points.length - 1] ?? { x: 0, y: 0 };
  const b = points[pos.index + 1];
  if (!b || pos.t <= 0) return { x: a.x, y: a.y };
  return { x: a.x + (b.x - a.x) * pos.t, y: a.y + (b.y - a.y) * pos.t };
}

/** The same read for a channel aligned with the points — `InkMark.pressures`. A channel
 *  shorter than the polyline (a malformed document) falls back to the last value it has. */
export function valueAtPos(values: readonly number[], pos: PolyPos): number {
  const a = values[pos.index] ?? values[values.length - 1] ?? 0;
  const b = values[pos.index + 1];
  if (b === undefined || pos.t <= 0) return a;
  return a + (b - a) * pos.t;
}

/**
 * The sub-intervals of segment `a→b` that lie strictly inside a disc of `radius` around any
 * of `discs`, merged and sorted. Empty when the segment escapes every disc.
 *
 * Strictly inside, never "on the boundary": a tangent touch removes a zero-length piece of
 * ink, and admitting it would split a stroke into two pieces at a point the user cannot see
 * was cut. `disc > 0` (not `>= 0`) is that rule.
 *
 * A ZERO-LENGTH SEGMENT is not a rounding curiosity here — a pointer stream repeats its
 * coordinate whenever the hand rests, and unlike the rest of this module the erase path
 * cannot `sanitise` those away first, because dropping points would shift every index out
 * of step with the `pressures` channel the caller reads at them.
 */
function insideIntervals(
  a: MarkPt,
  b: MarkPt,
  discs: readonly MarkPt[],
  radius: number,
): [number, number][] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const A = dx * dx + dy * dy;
  const rSq = radius * radius;
  const raw: [number, number][] = [];
  for (const c of discs) {
    const fx = a.x - c.x;
    const fy = a.y - c.y;
    if (A === 0) {
      // A point, not a segment: it is either wholly in or wholly out. (Also the NaN-safe
      // branch for a duplicated non-finite sample — the comparison is false either way.)
      if (fx * fx + fy * fy < rSq) raw.push([0, 1]);
      continue;
    }
    // |a + t(b-a) - c|² = r², solved for t. Non-finite input makes `det` NaN, and `NaN > 0`
    // is false, so a corrupt sample survives the eraser instead of poisoning the stroke.
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - rSq;
    const det = B * B - 4 * A * C;
    if (!(det > 0)) continue;
    const root = Math.sqrt(det);
    const t0 = (-B - root) / (2 * A);
    const t1 = (-B + root) / (2 * A);
    if (t1 <= 0 || t0 >= 1) continue; // the crossing is off this segment's ends
    raw.push([Math.max(0, t0), Math.min(1, t1)]);
  }
  if (raw.length <= 1) return raw;
  // Merge, so the walk below sees one interval per continuous erased run rather than one
  // per disc — a drag's discs overlap heavily by construction (see `sweepDiscs`).
  raw.sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const last = out[out.length - 1];
    const cur = raw[i];
    if (cur[0] <= last[1]) last[1] = Math.max(last[1], cur[1]);
    else out.push(cur);
  }
  return out;
}

/** Is this vertex strictly inside one of the discs? The companion rule to `insideIntervals`,
 *  and it must agree with it: a vertex ON the boundary is NOT erased, so a run may open there. */
function insideAny(p: MarkPt, discs: readonly MarkPt[], radius: number): boolean {
  const rSq = radius * radius;
  for (const c of discs) {
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    if (dx * dx + dy * dy < rSq) return true;
  }
  return false;
}

/** Collapse consecutive positions that name the same spot — see `erasePolyline`'s filter. */
function dropRepeats(run: readonly PolyPos[]): PolyPos[] {
  const out: PolyPos[] = [];
  for (const p of run) {
    const last = out[out.length - 1];
    if (last && last.index === p.index && last.t === p.t) continue;
    out.push(p);
  }
  return out;
}

/**
 * Cut a polyline where a sequence of discs covers it, and hand back what survives.
 *
 * This is PRECISION erase, the counterpart to `hitTest`'s object erase. Object erase asks
 * "is the eraser on this stroke?" and deletes the whole thing; this asks "which parts of
 * this stroke did the eraser actually pass over?" and keeps the rest. One stroke can come
 * back as several runs — erasing the middle of a slur leaves two — which is why the return
 * type is a list of lists.
 *
 * THE CUT IS AT THE DISC, NOT AT THE DISC PLUS THE STROKE'S HALF-WIDTH, which is the one
 * place this deliberately disagrees with `hitTest`. `hitTest` widens by `width/2` because
 * it answers "is the user pointing at ink?", and ink is as wide as it is drawn. Here the
 * question is where to CUT, and cutting the centreline `width/2` beyond the eraser would
 * open a gap wider than the eraser the user watched pass over it — worse on a highlighter,
 * where half the width is a substantial band. Cutting at the disc leaves the round caps of
 * the two survivors poking `width/2` into the gap, which is exactly what the ink of a real
 * stroke does either side of a rubbed-out patch.
 *
 * `discs` is a SEQUENCE, not one point, because a pointermove at drag speed jumps tens of
 * pixels: erasing only at the sampled positions leaves untouched islands of ink between
 * them, the "the eraser skipped" complaint. The caller fills in the gap (`sweepDiscs`) and
 * every disc of the move is applied in ONE pass, so a stroke crossed by a fast flick is cut
 * once at each end rather than shredded into a piece per sample.
 *
 * `null` means NOT TOUCHED — the caller must keep the mark exactly as it is, references and
 * all, rather than rebuilding an identical one (which would mint new ids and a new document
 * revision on every pointermove of a drag that erased nothing). An empty array means the
 * whole polyline was covered.
 *
 * Points are NOT sanitised first, unlike everywhere else in this module: `pressures` is
 * aligned with `points` by index, so dropping a duplicate sample here would silently
 * shift a fountain stroke's pressure channel by one for the rest of the stroke.
 */
export function erasePolyline(
  points: readonly MarkPt[],
  discs: readonly MarkPt[],
  radius: number,
): PolyPos[][] | null {
  const r = Number.isFinite(radius) && radius > 0 ? radius : 0;
  const n = points.length;
  if (n === 0 || r === 0 || discs.length === 0) return null;

  const first = points[0] as MarkPt;
  if (n === 1) return insideAny(first, discs, r) ? [] : null;

  const runs: PolyPos[][] = [];
  let run: PolyPos[] | null = null;
  let touched = false;

  for (let i = 0; i < n - 1; i++) {
    const a = points[i] as MarkPt;
    const b = points[i + 1] as MarkPt;
    // A run that is not open starts here unless this vertex is itself erased. (The previous
    // segment leaves a run open by pushing its own end vertex, so this only fires at the
    // stroke's start and just after an erased stretch that ended exactly on a vertex.)
    if (run === null && !insideAny(a, discs, r)) run = [{ index: i, t: 0 }];
    for (const [s, e] of insideIntervals(a, b, discs, r)) {
      if (e <= s) continue; // a tangent: nothing removed, so nothing to split
      touched = true;
      if (run !== null) {
        run.push({ index: i, t: s });
        runs.push(run);
        run = null;
      }
      // Reopen where the ink comes back out. At `e === 1` the disc runs past this segment's
      // end, so the decision belongs to the next segment (or to nothing, at the last one).
      if (e < 1) run = [{ index: i, t: e }];
    }
    if (run !== null) run.push({ index: i + 1, t: 0 });
  }
  if (run !== null) runs.push(run);

  if (!touched) return null;
  // A run of one position (or of coincident ones) is a zero-length piece of stroke sitting
  // ON the erased boundary — the user rubbed it out, and keeping it would leave an
  // invisible dot in the document that still costs an id and a sync entry. Coincident
  // positions are reachable when a disc's edge lands exactly on a stored vertex, so they
  // are collapsed before the length test rather than trusted not to happen.
  return runs.map(dropRepeats).filter((rn) => rn.length >= 2);
}

/**
 * Fill in the gap between two samples of an erase drag with overlapping discs.
 *
 * A pointermove arrives every ~8ms, which at drag speed is tens of pixels of travel, and a
 * precision eraser that only acts at the sampled points leaves a dotted line of surviving
 * ink between them. Stepping along the move at HALF the radius means consecutive discs
 * overlap by half their diameter, so the swept region is continuous with room to spare.
 *
 * `aspect` is the x-scale that makes the space isotropic — a `pixel` anchor measures x in
 * page WIDTHS and y in page HEIGHTS, so a step computed without it is a different physical
 * distance on each axis (and on a portrait page the horizontal gaps are the ones that show).
 * The returned points are in the caller's own (unscaled) space regardless.
 *
 * Bounded by `ERASE_SWEEP_MAX_STEPS`: a pointer can jump the width of the screen — a
 * capture handover, a scroll, a pen re-entering after leaving the glass — and that jump is
 * not a stroke of the eraser the user made. Past the bound the sweep is spread coarsely
 * over the jump rather than allowed to cost unbounded work.
 */
export const ERASE_SWEEP_STEP_FRACTION = 0.5;
export const ERASE_SWEEP_MAX_STEPS = 64;

export function sweepDiscs(
  from: MarkPt | null | undefined,
  to: MarkPt,
  radius: number,
  aspect = 1,
): MarkPt[] {
  if (!isFinitePt(to)) return [];
  if (!isFinitePt(from) || !(radius > 0)) return [{ x: to.x, y: to.y }];
  const k = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const dx = (to.x - from.x) * k;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const step = radius * ERASE_SWEEP_STEP_FRACTION;
  if (!(dist > step)) return [{ x: to.x, y: to.y }];
  const steps = Math.min(Math.ceil(dist / step), ERASE_SWEEP_MAX_STEPS);
  const out: MarkPt[] = [];
  // From the step AFTER `from` through `to` inclusive: `from` was already swept by the
  // previous move (or by the pointerdown), so re-covering it is pure duplicate work.
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    out.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
  }
  return out;
}

/**
 * Axis-aligned bounding box of a point list.
 *
 * Used to skip marks a gesture cannot possibly be touching before doing per-segment work,
 * and to place selection affordances. Built with explicit comparisons rather than
 * `Math.min(...xs)`: spreading a several-hundred-point stroke into an argument list is a
 * documented way to blow the call stack, and this runs per mark per frame.
 *
 * An empty (or entirely non-finite) list returns a zero box AT THE ORIGIN rather than the
 * ±Infinity box the naive accumulator produces. That matters because an infinite box
 * intersects every query, so a corrupt stroke would answer "yes" to every broad-phase
 * test and quietly become un-skippable.
 */
export function boundsOf(points: readonly MarkPt[]): { x: number; y: number; w: number; h: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;

  for (const p of points) {
    if (!isFinitePt(p)) continue;
    seen = true;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  if (!seen) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
