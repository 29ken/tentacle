/**
 * The PRECISION eraser: rub out the part of a stroke the eraser passed over, keep the rest.
 *
 * WHY BOTH ERASERS EXIST. The original eraser is object-level — touch a stroke anywhere and
 * the whole stroke goes (see `inkGeom.hitTest`, which argues the case). That is the right
 * unit for the edits this audience makes most: a 2 that should be a 3, a bowing that
 * reverses. One stroke is one intention. But it is the wrong unit the moment a stroke is
 * LONGER than the mistake in it — a phrase-long slur with one bad end, a bracket drawn a
 * bar too far, a circle that swallowed the wrong note — where whole-stroke erase costs the
 * whole slur and a re-draw. Every serious annotation app ships both for that reason, and
 * this is ours: `stroke` and `precise`, chosen in the eraser's dropdown.
 *
 * WHY IT IS A SPLIT, NOT A MASK. Marks are vectors, not pixels — the document stores a
 * polyline, and it is re-drawn at whatever size and zoom the reader is showing (that is the
 * whole point of the anchor design in `types.ts`). So "erase these pixels" has no
 * representation here, and a stored erase-mask would have to be re-rasterised against every
 * layout and would never survive a re-flow. Cutting the polyline itself is exact at every
 * zoom, exports correctly, and needs no new mark kind: the two halves of an erased slur are
 * two ordinary ink marks, and everything downstream — rendering, the PDF export, the other
 * eraser, the account sync — already knows what to do with them.
 *
 * WHY THIS IS A SEPARATE, DOM-FREE MODULE: same reason as its neighbours. This is the
 * arithmetic that decides whether a student's phrase mark comes back in two correct pieces
 * or as a shredded row of crumbs, and the component that calls it cannot be unit-tested
 * (no jsdom). The geometry underneath is in `inkGeom.erasePolyline`; what this file adds is
 * the mark-level half — which kinds can be cut at all, what the pieces inherit, and what
 * they must NOT inherit.
 */
import { boundsOf, erasePolyline, pointAtPos, valueAtPos, type PolyPos } from "./inkGeom.ts";
import type { InkMark, Mark, MarkPt, TapeMark } from "./types.ts";

/**
 * The precision eraser's reach, as a fraction of the object eraser's.
 *
 * Not the same number, and the difference is the point of the tool. The object eraser is
 * sized as a FINGERTIP (`markRender.ERASE_RADIUS_CLIENT_PX`, `exportPdf.ERASE_RADIUS_FRACTION`)
 * because it only has to say WHICH stroke you mean, and an over-reach there costs at most
 * one wrong stroke. A precision eraser's reach is the width of the gap it opens, so the same
 * fingertip would make it useless for the job the stroke eraser cannot do — taking out one
 * crossing of an X, or the tail of a slur that runs into a fingering. Half is small enough to
 * carve with and still several times the drawn width of a pen stroke, so it bites on the
 * first pass instead of feeling dead.
 *
 * One factor for both surfaces, applied to each surface's own reach, so a scan and an
 * engraving stay in proportion rather than needing two numbers kept in step by hand.
 */
export const PRECISE_ERASE_SCALE = 0.5;

/** Which mark kinds a precision erase can cut. Everything else — a stamp, a text note — is a
 *  GLYPH, and half a "3" is not a mark: those fall back to whole-object erase in the caller
 *  (`precisionErase` returns null for them, which is exactly "I did not handle this"). */
export function isCuttable(mark: Mark): mark is InkMark | TapeMark {
  return mark.kind === "ink" || mark.kind === "tape";
}

/**
 * How far past the eraser's disc the CENTRELINE has to be cut: by the mark's own half-width.
 *
 * WHY THE CENTRELINE IS NOT THE THING BEING ERASED. A cut ends a stroke's polyline, but the
 * stroke is DRAWN as that polyline swept by a round pen of `width` — `strokeLinecap: "round"`
 * on every surface — so the ink carries on for another `width / 2` past the last point. Cut
 * the centreline exactly at the disc and the two survivors' caps each bulge half a width back
 * INTO the hole the user just watched the eraser open. The visible gap is therefore not the
 * eraser's diameter but `2·radius − width`, and that subtraction is the whole bug:
 *
 *   pen (0.0025 wide, eraser 0.012 across)  →  0.0095 of hole. Looks right; nobody complained.
 *   highlighter (0.018)                     →  a NEGATIVE gap: the two caps overlap by 0.006,
 *                                              and because a highlighter is translucent they
 *                                              composite to a DARKER lens exactly where the
 *                                              erase happened.
 *   tape (0.028)                            →  the caps overrun each other by more than the
 *                                              hole, so nothing at all opens until the drag is
 *                                              longer than the tape is wide — and then a
 *                                              width-sized chunk appears at once. That is the
 *                                              reported "erases by chunk, not by pixel".
 *
 * Adding the half-width makes the VISIBLE hole equal the eraser's disc for every tool, which
 * is what the hover ring has been promising all along, and is the same widening `hitTest`
 * makes for the same reason: ink is as wide as it is drawn, not as wide as its spine. It also
 * ends the DEAD ZONE that made a wide mark feel broken from the other side — the old radius
 * demanded the disc reach the spine, so the outer third of a highlighter and the outer half of
 * a tape could be rubbed over all day with nothing happening.
 *
 * The cost, and it is the right way round: near a stroke's END the cut now takes up to a
 * half-width of centreline whose ink lay just OUTSIDE the disc — a crescent thinner than half
 * the stroke is wide, which drawn on its own reads as a blob rather than as stroke. Erring the
 * other way leaves ink standing inside the eraser's own path, which is what this fixes.
 *
 * For a FOUNTAIN stroke the width varies with pressure (`fountain.pressureToWidth` scales this
 * base by 0.4–1.7), and the radius has to be chosen before the cut positions are known. The
 * base is used: it under-widens the heaviest part of a stroke by less than the old code
 * under-widened all of it, and over-widening would eat the thin tapers.
 *
 * `widthScale` converts the STORED width into the same unit as `radius`, and it exists because
 * the two surfaces genuinely disagree about which axis a `pixel`-anchored width is measured
 * against. The raster surface stores every scalar as a fraction of the page HEIGHT
 * (`exportPdf.SCALARS_ARE_PAGE_HEIGHT_FRACTIONS`), which is already the isotropic unit here, so
 * it passes 1. The frozen engraving divides an ink or tape width by the page WIDTH
 * (`MarkOverlay`, and `markRender.drawMarks` multiplies it back by `scaleX`), so it passes the
 * page aspect — without which the half-width term overshoots by 1/aspect, ~1.41× on portrait A4,
 * and a rub opens a hole visibly wider than the hover ring promised.
 */
function cutRadius(mark: InkMark | TapeMark, radius: number, widthScale: number): number {
  const w = mark.width;
  return Number.isFinite(w) && w > 0 ? radius + (w * widthScale) / 2 : radius;
}

/** Do the discs come nowhere near this stroke? A cheap box test before the per-segment
 *  arithmetic — an erase drag touches one or two marks on a page that may hold a hundred. */
function farApart(points: readonly MarkPt[], discs: readonly MarkPt[], radius: number): boolean {
  const s = boundsOf(points);
  const d = boundsOf(discs);
  return (
    d.x - radius > s.x + s.w ||
    d.x + d.w + radius < s.x ||
    d.y - radius > s.y + s.h ||
    d.y + d.h + radius < s.y
  );
}

/**
 * Cut one mark with the discs of one erase move.
 *
 * `discs` and `radius` are in the MARK's own units and RELATIVE to its anchor — the same
 * space `markRender.hitMarkEngraved` takes, and the same space `InkMark.points` is stored
 * in. There is no pixel fallback for the same reason `hitTest` offers none: a caller that
 * forgets to convert should get an obviously dead eraser, not one that works at one zoom.
 *
 * `aspect` makes that space ISOTROPIC by scaling x — a `pixel` anchor measures x in page
 * WIDTHS and y in page HEIGHTS, so without it the eraser reaches ~29% further sideways than
 * up-down on a portrait page (`exportPdf.hitMarkPixel` corrects the same skew for the same
 * reason). Pass 1 for an engraved anchor, whose staff spaces are square by construction.
 *
 * Returns:
 *   null — not touched. The caller MUST keep the mark as it is: rebuilding an identical one
 *          would mint new ids and a document revision on every pointermove of a drag.
 *   []   — wholly erased.
 *   [..] — what is left, in the original's paint order, as new marks.
 *
 * WHAT THE PIECES INHERIT, and the two that matter:
 *   - The ANCHOR, unchanged. `points` are stored relative to the anchor and nothing
 *     requires the first to be the origin, so re-basing each piece onto its own first
 *     sample would be arithmetic with nothing to buy — and on a `note`/`region` anchor it
 *     would silently re-attach the piece to a different measure.
 *   - `at`, unchanged. It is the DRAW time, and `markMerge.byDrawOrder` sorts the merged
 *     document by it: stamping the pieces with "now" would lift an erased-through stroke
 *     above the tape laid over it the moment another device merged the change.
 *
 * WHAT THEY DO NOT INHERIT is the `id`, and that is deliberate rather than incidental. An
 * id is the unit of erase, of sync and of tombstoning; if a piece kept the original's id,
 * a device still holding the UNCUT original would meet it in `markMerge.pickMark` as two
 * versions of one mark and could pick the uncut one back — an erase that silently undoes
 * itself days later. Fresh ids plus a tombstone for the original (see `markDoc.spliceMarks`)
 * make the outcome the same on both devices.
 */
export function precisionErase(
  mark: Mark,
  discs: readonly MarkPt[],
  radius: number,
  aspect: number,
  mintId: () => string,
  /** How to read `mark.width` in the isotropic unit `radius` is in — 1 where widths are stored
   *  against the page height (the raster surface), the page aspect where they are stored against
   *  its width (the frozen engraving). See `cutRadius`; the default is the raster convention. */
  widthScale = 1,
): Mark[] | null {
  if (!isCuttable(mark)) return null;
  const points = mark.points;
  if (!Array.isArray(points) || points.length === 0) return null;
  if (!(radius > 0) || discs.length === 0) return null;

  const k = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const scaled = points.map((p) => ({ x: p.x * k, y: p.y }));
  const scaledDiscs = discs.map((p) => ({ x: p.x * k, y: p.y }));
  // The cut reaches a half-width past the disc so the hole that OPENS is the eraser's own
  // size — see `cutRadius`. The isotropic scaling above leaves y alone, so `radius` is in
  // page-height (or staff-space) units and the width is converted into them by `widthScale`.
  const cut = cutRadius(mark, radius, Number.isFinite(widthScale) && widthScale > 0 ? widthScale : 1);
  if (farApart(scaled, scaledDiscs, cut)) return null;

  const runs = erasePolyline(scaled, scaledDiscs, cut);
  if (runs === null) return null;
  if (runs.length === 0) return [];

  // The cut positions were found in the scaled space, but a position is an index and a
  // parameter — both survive an axis scaling untouched — so the surviving points are read
  // straight off the ORIGINAL array and never scaled back (which would round-trip every
  // coordinate through a multiply and a divide for no gain).
  const pressures =
    mark.kind === "ink" && Array.isArray(mark.pressures) ? mark.pressures : null;
  return runs.map((run: PolyPos[]) => {
    const piece: Mark = {
      ...mark,
      id: mintId(),
      points: run.map((pos) => pointAtPos(points, pos)),
    };
    if (pressures) {
      (piece as InkMark).pressures = run.map((pos) => valueAtPos(pressures, pos));
    }
    return piece;
  });
}
