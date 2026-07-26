/**
 * The projection between an `Anchor` and the screen — the only place that knows how a
 * semantic mark becomes a pixel, and back.
 *
 * WHY IT TAKES A SNAPSHOT INSTEAD OF AN OSMD INSTANCE: `ScoreView` re-lays-out the whole
 * score on every zoom (`osmd.zoom = z; osmd.render()`), so the engraved geometry this
 * module consumes is regenerated constantly and differs on every device width. Depending
 * on OSMD directly would make the one piece of arithmetic that decides whether a fingering
 * lands on its note untestable in node, which is exactly backwards: the risky part should
 * be the tested part. `LayoutSnapshot` is therefore a plain description of "where things
 * were engraved this time round", cheap for the renderer to produce and trivial for a test
 * to fabricate at any scale.
 *
 * WHY THE OFFSETS ARE IN STAFF SPACES, NOT PIXELS: this is the entire mechanism by which a
 * mark survives zoom. A staff space (one line gap) is the unit engraving itself is built
 * from — noteheads, stem lengths, and the gap where fingerings print are all defined in it
 * — so it scales with the notation by construction. Zoom in OSMD is a similarity transform
 * about the layout origin: every box coordinate and `staffSpacePx` scale by the same factor
 * k. So a point reconstructed as `origin + offset * staffSpacePx` scales by exactly k too,
 * and the mark holds its position relative to the note forever. Store 14 pixels instead and
 * the mark walks off its note the moment the user pinches. Every conversion below multiplies
 * by `staffSpacePx` on the way out and divides on the way in, without exception.
 *
 * WHY IT RETURNS null RATHER THAN A BEST GUESS: a snapshot can legitimately be missing an
 * anchor's target — the score was re-imported with different measures, the part changed, or
 * the renderer only laid out the visible pages. There is no honest coordinate for a mark
 * whose note does not exist, and the tempting fallbacks are all worse than nothing: (0, 0)
 * dumps a pile of fingerings in the top-left corner of page one, and "nearest surviving
 * measure" attaches a bowing to music the user never marked. A mark that cannot be placed
 * must be SKIPPED and counted — see `placeAnchored`, which hands the caller the skipped
 * items so a UI can say so instead of quietly losing them.
 */
import type { Anchor } from "./types.ts";

/** One engraved note, keyed the way an `Anchor` names it. Boxes are in RENDERED pixels
 *  relative to the page's top-left, at whatever zoom produced this snapshot. */
export interface NoteBox {
  measure: number;
  staff: number;
  noteIndex: number;
  /**
   * The note's WRITTEN beat — quarter notes from the top of the score (OSMD's
   * `sourceNote.getAbsoluteTimestamp().RealValue × 4`), the same basis the immersive reader's
   * playback cursor rides (repeats replay the written beat). Optional/opt-in: only populated when
   * `buildSnapshot` is asked to `captureBeats` (the per-page reader's cursor), absent otherwise —
   * anchors/marks never read it, so it is inert for every existing consumer.
   */
  beat?: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One engraved measure. Carries `page` because notes do not — page assignment is a
 *  property of where the system landed in the re-flow, not of the note. */
export interface MeasureBox {
  /**
   * OSMD's RUNNING measure number (unique, 1 per source-measure) — the key anchors and per-page
   * slicing are expressed in. Kept unique on purpose: printed numbers repeat across split bars.
   */
  measure: number;
  /**
   * The number ENGRAVED above this bar (`printedNumber.ts`) — what a musician reads and what the
   * page-turn editor displays. Optional/back-compat: absent on hand-built boxes, and every
   * consumer falls back to `measure`, so it is the identity for editions where the two agree.
   */
  printed?: number;
  staff: number;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The engraved layout as it currently stands. Produced fresh after every render. */
export interface LayoutSnapshot {
  /** Pixels per staff-line gap AT THE RENDERED SCALE. Zoom multiplies this along with
   *  every box coordinate, which is what makes staff-space offsets scale-free. */
  staffSpacePx: number;
  /**
   * Per-PAGE pixels-per-staff-space, indexed by page — the per-page reader's addition, ABSENT on
   * the single-engraving reader.
   *
   * `ScoreView` is one frozen engraving zoomed by one transform, so a staff space is the SAME
   * `staffSpacePx` on every page and this stays undefined (the scalar is the whole answer — the
   * behaviour every existing caller depends on). `PerPageScoreView` renders each page at its OWN
   * note size, so a staff space is a different number of on-screen pixels per page; it supplies one
   * entry per page (already folded through that page's normalising scale, and its boxes are remapped
   * to match), and every conversion below reads THIS page's value via `staffSpacePxAt` instead of the
   * single global one. Absent, or a page with no/degenerate entry, falls back to `staffSpacePx`. */
  staffSpacePxByPage?: readonly number[];
  notes: NoteBox[];
  measures: MeasureBox[];
  pages: number;
  /** Page box in pixels. Only needed to create or place `pixel` anchors, which are
   *  normalised fractions of it; engraved anchors never touch it. Optional because the
   *  MusicXML path has no fixed page raster to normalise against. */
  pageSize?: { width: number; height: number };
}

/**
 * A resolved on-screen position.
 *
 * `unit` is not decoration. Engraved anchors resolve to PIXELS and `pixel` anchors resolve
 * to NORMALISED 0..1 page fractions (that is what `types.ts` stores, so that scans survive
 * zoom and device pixel ratio without a page box). Those two numbers look identical and
 * differ by three orders of magnitude, so the discriminant is carried explicitly rather
 * than left for each call site to remember and one of them to get wrong.
 */
export interface ScreenPoint {
  page: number;
  x: number;
  y: number;
  unit: "px" | "pageFraction";
}

/**
 * How close a tap must be to a notehead to attach to it, in STAFF SPACES.
 *
 * Chosen against the engraving rather than the finger. A staff is 4 spaces tall, and the
 * fingerings and bow marks this palette exists for print roughly 2-3 spaces off the head,
 * so 3 spaces reaches the whole band where the user actually aims. It is also below the
 * horizontal spacing of adjacent notes in ordinary passagework, so a tap that is plainly
 * nearer one note than its neighbour resolves to that note, and a tap out in the margin or
 * between systems finds nothing and falls back to a region anchor instead of grabbing a
 * note from across the page. At a typical ~10px staff space this is ~30px — deliberately
 * under the 44px touch target, because generosity here is not free: it is what makes a
 * mark silently attach to the wrong note, which is worse than making the user tap again.
 */
export const NOTE_ATTACH_STAFF_SPACES = 3;

/**
 * How far from a measure box a point may be and still be considered inside that region,
 * in STAFF SPACES. Points inside the box are always accepted; this bounds the fallback.
 *
 * 12 spaces is about three staff heights — enough to cover ledger lines, a text mark
 * written well above the staff, and the margin either side of a system, while staying
 * inside the typical gap between two systems so a stray point does not attach to the
 * staff above. Past that the user is pointing at a different system and we would rather
 * return null than invent an association.
 */
export const REGION_ATTACH_STAFF_SPACES = 12;

interface LayoutIndex {
  notes: Map<string, NoteBox>;
  measures: Map<string, MeasureBox>;
  /** measure+staff -> page, so a note anchor can find the page its notes never carry. */
  pageOf: Map<string, number>;
}

const noteKey = (measure: number, staff: number, noteIndex: number): string =>
  `${measure}|${staff}|${noteIndex}`;
const measureKey = (measure: number, staff: number): string => `${measure}|${staff}`;

/**
 * Build the lookup tables for a snapshot.
 *
 * Exported so a caller resolving many marks against one layout pays the O(n) indexing once
 * rather than once per mark — `placeAnchored` does exactly that. On a duplicate key the
 * FIRST entry wins, so a malformed snapshot resolves deterministically instead of depending
 * on array order.
 */
export function indexLayout(l: LayoutSnapshot): LayoutIndex {
  const notes = new Map<string, NoteBox>();
  for (const n of l.notes) {
    const k = noteKey(n.measure, n.staff, n.noteIndex);
    if (!notes.has(k)) notes.set(k, n);
  }
  const measures = new Map<string, MeasureBox>();
  const pageOf = new Map<string, number>();
  for (const m of l.measures) {
    const k = measureKey(m.measure, m.staff);
    if (!measures.has(k)) {
      measures.set(k, m);
      pageOf.set(k, m.page);
    }
  }
  return { notes, measures, pageOf };
}

/** A snapshot with no usable scale cannot place anything — every conversion here divides
 *  or multiplies by it, and a 0 or NaN would produce Infinity coordinates rather than an
 *  error the caller can act on. */
const usableScale = (l: LayoutSnapshot): boolean =>
  Number.isFinite(l.staffSpacePx) && l.staffSpacePx > 0;

/**
 * The pixels-per-staff-space for one PAGE — the single hook the per-page reader needs.
 *
 * Structural, not typed to `LayoutSnapshot`, so `markRender`'s `RenderGeometry` (which carries the
 * same two fields) shares this one implementation and the two cannot drift. On the single-engraving
 * reader `staffSpacePxByPage` is undefined and this is exactly `src.staffSpacePx` — so every scalar
 * call site is byte-for-byte unchanged. On the per-page reader it is the entry for `page`, the number
 * of host pixels a staff space spans on that page after its own note-size normalisation; a page out
 * of range or with a non-positive entry degrades to the scalar rather than producing Infinity
 * coordinates. */
export function staffSpacePxAt(
  src: { staffSpacePx: number; staffSpacePxByPage?: readonly number[] },
  page: number,
): number {
  const per = src.staffSpacePxByPage;
  if (per && Number.isFinite(page) && page >= 0 && page < per.length) {
    const v = per[page];
    if (Number.isFinite(v) && v > 0) return v;
  }
  return src.staffSpacePx;
}

/** The notehead's centre — the origin every note anchor's offset is measured from.
 *  Centre rather than a corner because the offset's meaning ("above the head", "left of
 *  the head") is about the head itself, and the centre is the one point that does not move
 *  when a stem or accidental changes the box's extent. */
const noteOrigin = (n: NoteBox): { x: number; y: number } => ({
  x: n.x + n.width / 2,
  y: n.y + n.height / 2,
});

/**
 * The measure's origin: its TOP-LEFT, i.e. the barline at the top staff line.
 *
 * Not the centre, and that choice is load-bearing for re-flow. Justification stretches
 * measures to fill a system, so a measure's width changes between layouts while its left
 * barline stays pinned to the musical position the user was pointing at. An offset stored
 * from the centre would drift by half the width delta every time the window resized; an
 * offset from the left barline does not move at all.
 */
const measureOrigin = (m: MeasureBox): { x: number; y: number } => ({ x: m.x, y: m.y });

/** Distance from a point to the nearest point of a box; 0 inside. Used instead of centre
 *  distance so a tall box (a chord, a stem) is not penalised for its height when the point
 *  sits right beside it. */
function rectDistance(p: { x: number; y: number }, b: { x: number; y: number; width: number; height: number }): number {
  const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.width));
  const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.height));
  return Math.hypot(dx, dy);
}

function centerDistance(p: { x: number; y: number }, b: { x: number; y: number; width: number; height: number }): number {
  return Math.hypot(p.x - (b.x + b.width / 2), p.y - (b.y + b.height / 2));
}

function anchorToPointIndexed(a: Anchor, l: LayoutSnapshot, idx: LayoutIndex): ScreenPoint | null {
  if (a.kind === "pixel") {
    // Normalised fractions pass through untouched: they are already scale-free, and
    // multiplying them by staffSpacePx would be a category error. The only thing that can
    // make a pixel anchor unplaceable is its page not existing in this snapshot.
    if (!Number.isFinite(a.page) || a.page < 0 || a.page >= l.pages) return null;
    return { page: a.page, x: a.x, y: a.y, unit: "pageFraction" };
  }

  if (!usableScale(l)) return null;
  const mk = measureKey(a.measure, a.staff);

  if (a.kind === "region") {
    const m = idx.measures.get(mk);
    if (!m) return null;
    // The scale is THIS measure's page — one value on the single-engraving reader, per-page on the
    // per-page one (where the box is remapped to match, so origin + offset·ss stays consistent).
    const ss = staffSpacePxAt(l, m.page);
    const o = measureOrigin(m);
    return { page: m.page, x: o.x + a.dx * ss, y: o.y + a.dy * ss, unit: "px" };
  }

  const n = idx.notes.get(noteKey(a.measure, a.staff, a.noteIndex));
  if (!n) return null;
  // Notes carry no page, so it comes from the measure they live in. If the snapshot has no
  // box for that measure the page is genuinely unknown — EXCEPT on a single-page layout,
  // where there is only one answer and refusing to place would be pedantry. Anything else
  // would be a guess, so it is null.
  const page = idx.pageOf.get(mk) ?? (l.pages === 1 ? 0 : null);
  if (page === null) return null;
  const ss = staffSpacePxAt(l, page);
  const o = noteOrigin(n);
  return { page, x: o.x + a.dx * ss, y: o.y + a.dy * ss, unit: "px" };
}

/** Resolve one anchor against a layout. `null` means the target is not in this snapshot —
 *  see the module note on why that is not a placeable condition. */
export function anchorToPoint(a: Anchor, l: LayoutSnapshot): ScreenPoint | null {
  return anchorToPointIndexed(a, l, indexLayout(l));
}

/**
 * The nearest engraved note to a point, or null if none is within `maxDistPx`.
 *
 * `page` on the point is honoured when given: two systems on different pages occupy the
 * same pixel rectangle, so without it a tap on page 2 can attach to a note on page 1.
 * Ties are broken by centre distance and then by musical position, so the result is a pure
 * function of the snapshot rather than of array order.
 */
export function nearestNote(
  p: { x: number; y: number; page?: number },
  l: LayoutSnapshot,
  maxDistPx: number,
): NoteBox | null {
  const idx = indexLayout(l);
  let best: NoteBox | null = null;
  let bestRect = Infinity;
  let bestCenter = Infinity;

  for (const n of l.notes) {
    if (p.page !== undefined) {
      const page = idx.pageOf.get(measureKey(n.measure, n.staff)) ?? (l.pages === 1 ? 0 : null);
      if (page !== p.page) continue;
    }
    const rd = rectDistance(p, n);
    if (rd > maxDistPx) continue;
    const cd = centerDistance(p, n);
    if (
      rd < bestRect ||
      (rd === bestRect && cd < bestCenter) ||
      (rd === bestRect && cd === bestCenter && best !== null && isEarlier(n, best))
    ) {
      best = n;
      bestRect = rd;
      bestCenter = cd;
    }
  }
  return best;
}

const isEarlier = (a: NoteBox, b: NoteBox): boolean =>
  a.measure !== b.measure
    ? a.measure < b.measure
    : a.staff !== b.staff
      ? a.staff < b.staff
      : a.noteIndex < b.noteIndex;

/**
 * Turn a screen point into the strongest anchor it can support.
 *
 * `prefer: "note"` degrades to a region anchor when nothing is within
 * `NOTE_ATTACH_STAFF_SPACES` — that is the intended path for ink and text, which are drawn
 * in the space between notes and would otherwise be unplaceable. The degradation only goes
 * one way: a caller asking for `"region"` gets a region or null, never a note, because a
 * caller that asked for the weaker anchor has usually already decided the mark spans notes.
 *
 * `prefer: "pixel"` requires `pageSize`, since a pixel anchor is stored as a fraction of
 * the page box and there is nothing to divide by without one.
 */
export function pointToAnchor(
  p: { page: number; x: number; y: number },
  l: LayoutSnapshot,
  prefer: "note" | "region" | "pixel",
): Anchor | null {
  if (prefer === "pixel") {
    const size = l.pageSize;
    if (!size || !(size.width > 0) || !(size.height > 0)) return null;
    if (!Number.isFinite(p.page) || p.page < 0 || p.page >= l.pages) return null;
    return { kind: "pixel", page: p.page, x: p.x / size.width, y: p.y / size.height };
  }

  if (!usableScale(l)) return null;
  // The scale of the page the point landed ON — `p.page`. `nearestNote`/`nearestMeasure` restrict
  // to that same page, so the box found and this scale always agree; scalar on the normal reader.
  const ss = staffSpacePxAt(l, p.page);

  if (prefer === "note") {
    const n = nearestNote(p, l, NOTE_ATTACH_STAFF_SPACES * ss);
    if (n) {
      const o = noteOrigin(n);
      // Divide by staffSpacePx — the exact inverse of the multiply in anchorToPoint, and
      // the reason this survives the next zoom.
      return {
        kind: "note",
        measure: n.measure,
        staff: n.staff,
        noteIndex: n.noteIndex,
        dx: (p.x - o.x) / ss,
        dy: (p.y - o.y) / ss,
      };
    }
  }

  const m = nearestMeasure(p, l, REGION_ATTACH_STAFF_SPACES * ss);
  if (!m) return null;
  const o = measureOrigin(m);
  return { kind: "region", measure: m.measure, staff: m.staff, dx: (p.x - o.x) / ss, dy: (p.y - o.y) / ss };
}

/** Nearest measure box on the point's page, bounded. Same tie-breaking discipline as
 *  `nearestNote`, so a point equidistant from two measures always picks the earlier one. */
function nearestMeasure(
  p: { page: number; x: number; y: number },
  l: LayoutSnapshot,
  maxDistPx: number,
): MeasureBox | null {
  let best: MeasureBox | null = null;
  let bestRect = Infinity;
  let bestCenter = Infinity;
  for (const m of l.measures) {
    if (m.page !== p.page) continue;
    const rd = rectDistance(p, m);
    if (rd > maxDistPx) continue;
    const cd = centerDistance(p, m);
    const earlier =
      best !== null && (m.measure !== best.measure ? m.measure < best.measure : m.staff < best.staff);
    if (rd < bestRect || (rd === bestRect && cd < bestCenter) || (rd === bestRect && cd === bestCenter && earlier)) {
      best = m;
      bestRect = rd;
      bestCenter = cd;
    }
  }
  return best;
}

/** What `placeAnchored` returns: the items it could position, and the ones it could not. */
export interface PlacementResult<T> {
  placed: { item: T; point: ScreenPoint }[];
  /** The items whose anchor had no target in this snapshot. Kept as items, not just a
   *  count, so a caller can report *which* marks are hidden rather than only how many. */
  skipped: T[];
}

/**
 * Resolve many anchored things at once against one layout.
 *
 * This is the API a renderer should use, for two reasons. It indexes the snapshot once
 * instead of once per mark, and — more importantly — it makes the skipped set impossible
 * to ignore: `anchorToPoint` returning null is easy to `filter(Boolean)` away, at which
 * point marks vanish with nothing to tell the user why. Generic over `{ anchor }` rather
 * than typed to `Mark` so the same routine serves anything anchored (marks today, a
 * teacher's comment pins later) without this module importing their shapes.
 */
export function placeAnchored<T extends { anchor: Anchor }>(
  items: readonly T[],
  l: LayoutSnapshot,
): PlacementResult<T> {
  const idx = indexLayout(l);
  const placed: { item: T; point: ScreenPoint }[] = [];
  const skipped: T[] = [];
  for (const item of items) {
    const point = anchorToPointIndexed(item.anchor, l, idx);
    if (point) placed.push({ item, point });
    else skipped.push(item);
  }
  return { placed, skipped };
}
