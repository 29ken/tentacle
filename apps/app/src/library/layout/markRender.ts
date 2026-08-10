/**
 * Turn resolved marks into flat drawing instructions — the arithmetic between
 * `anchors.placeAnchored` and an SVG element.
 *
 * WHY IT IS NOT IN THE COMPONENT: this project has no jsdom, so a React component cannot be
 * unit-tested at all. Every number that decides whether a down-bow lands on its note or a
 * finger-width away therefore has to live in a `.ts` module, and the component is left holding
 * only `<path d={…}>`. That is not a style preference here: the conversions below are the
 * second half of the anchor round-trip, and getting one of them wrong produces marks that look
 * *nearly* right — the failure that never gets noticed until a student's fingerings are in the
 * wrong place in a lesson.
 *
 * THE TWO COORDINATE SYSTEMS, and the trap between them. `ScreenPoint.unit` is `"px"` for
 * engraved anchors and `"pageFraction"` for pixel anchors, and `anchors.ts` carries that
 * discriminant explicitly precisely because the two look identical and differ by three orders
 * of magnitude. `InkMark.points` follow the SAME split: staff spaces for engraved anchors,
 * normalised 0..1 for pixel ones. So a stroke is scaled by `staffSpacePx` in one case and by
 * the page box in the other, and every function below dispatches on `unit` rather than
 * assuming. Output is always HOST pixels — page-local coordinates with the page's origin
 * added — because that is the one space the overlay element lives in.
 *
 * WHY GLYPHS ARE TEXT, NOT A FONT OR IMAGES: the violin palette in `types.ts` is 23 symbols,
 * of which the bowings are the only ones that are not literally digits or letters. Shipping a
 * music font (or 23 SVGs) to draw "3" and "sul G" would add a load-time cost and a licence
 * question for no legibility gain, and the two bow signs have adequate Unicode forms that
 * every iOS system font carries. If a real player says the glyphs read wrong, this table is
 * the one place to change — which is why it is a table.
 */
import type { InkMark, Mark, MarkPt, StampSymbol } from "../annot/types.ts";
import type { ScreenPoint } from "../annot/anchors.ts";
import { staffSpacePxAt } from "../annot/anchors.ts";
import { hitTest, toPath } from "../annot/inkGeom.ts";
import { fountainOutline } from "../annot/fountain.ts";

/**
 * What each palette symbol prints.
 *
 * Fingerings and positions print as the bare numeral, which is how they appear in every
 * edition — a violinist reads a small "3" above a note as a finger and a circled or
 * roman-ish numeral by the staff as a position, from context, not from decoration. Positions
 * use roman numerals for exactly that reason: it is the printed convention that distinguishes
 * "third position" from "third finger" without a label.
 */
export const STAMP_GLYPHS: Record<StampSymbol, string> = {
  finger0: "0",
  finger1: "1",
  finger2: "2",
  finger3: "3",
  finger4: "4",
  pos1: "I",
  pos2: "II",
  pos3: "III",
  pos4: "IV",
  pos5: "V",
  pos6: "VI",
  pos7: "VII",
  // U+2293 / U+2228: the standard down-bow (frog) and up-bow (tip) signs.
  bowDown: "⊓",
  bowUp: "∨",
  bowTip: "pt.",
  bowFrog: "fr.",
  bowWhole: "W.B.",
  bowUpper: "U.H.",
  bowLower: "L.H.",
  sulG: "sul G",
  sulD: "sul D",
  sulA: "sul A",
  sulE: "sul E",
};

/**
 * Stamp glyph size, in STAFF SPACES.
 *
 * 2.2 spaces of cap height is about the size a publisher sets fingerings at — roughly half a
 * staff height, large enough to read at arm's length on a stand and small enough that a run of
 * them above a scale passage does not merge into a line of text. In staff spaces rather than
 * pixels for the same reason every other offset is: it has to survive the viewport transform.
 */
export const STAMP_SIZE_STAFF_SPACES = 2.2;

/**
 * Ink stroke widths, in staff spaces.
 *
 * A pen at 0.25 spaces is about the weight of an engraved slur, so a hand-drawn bowing sits
 * alongside printed notation instead of shouting over it. A highlighter at 3 spaces is a bit
 * under a staff height — wide enough to band a phrase, narrow enough not to swallow the staff
 * above. Both are defaults the caller may override per mark; they exist so a new stroke has a
 * defensible width without every call site inventing one.
 */
export const INK_WIDTH_STAFF_SPACES = { pen: 0.25, highlighter: 3, fountain: 0.6 } as const;

/**
 * Tape width, in staff spaces.
 *
 * Both new widths keep `PdfReader`'s PROPORTIONS, expressed in this surface's own unit: on the
 * raster surface the fountain runs 2.4x the pen (0.006 vs 0.0025 of the page) and the tape
 * ~1.56x the highlighter (0.028 vs 0.018), so here the fountain is 0.25 x 2.4 = 0.6 staff
 * spaces and the tape ~4.5 — a strip wide enough to blot out a printed fingering or bowing in
 * one pass, exactly what it covers on the PDF.
 */
export const TAPE_WIDTH_STAFF_SPACES = 4.5;

/** Highlighter opacity. Ink you can read the notes through, which is the whole point of it. */
export const HIGHLIGHTER_OPACITY = 0.35;

/**
 * RDP tolerance for a stroke stored in NORMALISED page fractions (a `pixel` anchor), as opposed
 * to `inkGeom.INK_SIMPLIFY_TOLERANCE`, which is in staff spaces. A page fraction is ~1e3 smaller
 * than a staff space, so the staff-space tolerance would erase a whole stroke here.
 *
 * Deliberately duplicated from `exportPdf.PIXEL_INK_SIMPLIFY_TOLERANCE` (same value) rather than
 * imported, for the same reason `TEXT_WIDTH_PER_CHAR` is: this module is on the pointer path and
 * must stay importable by the overlay without dragging `exportPdf`'s Capacitor/pdf dependencies
 * onto it. `exportPdf.test.ts` pins its copy; this one is pinned by `markRender.test.ts`.
 */
export const PIXEL_INK_SIMPLIFY_TOLERANCE = 0.0004;

/**
 * How close the eraser reaches — a FINGERTIP, in client pixels, not a fixed distance in the
 * music.
 *
 * This started as a constant number of staff spaces and that was wrong in a way worth
 * recording, because it is the failure mode this whole file exists to prevent (a number that
 * looks right at one scale). Zoom here is a CSS transform, so a reach fixed in staff spaces
 * grows on screen with the zoom: at 4x on a phone-sized staff, 4 staff spaces is ~320 client
 * pixels of reach, and one erase tap deletes every stroke a third of a screen away — silent
 * data loss with no per-mark confirmation. At page-fit on a phone the same constant is ~15
 * client pixels and the eraser feels dead instead.
 *
 * A fingertip is a SCREEN-space quantity, so that is what this is. 36px sits between Apple's
 * 44pt minimum touch target and the ~30px a pencil tip covers — big enough to hit what you
 * are pointing at, small enough that it is not pointing at two strokes at once.
 */
export const ERASE_RADIUS_CLIENT_PX = 36;

/**
 * Hard ceiling on that reach, in STAFF SPACES.
 *
 * Zoomed far out, a fingertip covers a lot of music, and the safe direction is unambiguous:
 * attaching a mark to the WRONG note is silent and survives into a lesson, but ERASING the
 * wrong mark destroys a student's homework. So the reach is capped at 4 spaces — the old
 * constant, which was a defensible reach at reading zoom — and a user zoomed out past that
 * has to zoom in to erase precisely rather than have the eraser guess widely.
 */
export const ERASE_MAX_STAFF_SPACES = 4;

/**
 * Assumed advance width of one character, as a fraction of the font size, for giving a text
 * mark an erasable footprint without a canvas to measure with.
 *
 * Deliberately duplicated from `exportPdf.TEXT_WIDTH_PER_CHAR` rather than imported: that
 * module reaches `markDoc` → Capacitor and `pdfEncode`, and this one is on the pointer path
 * and must stay importable by anything. Same value, same reason (a slight over-estimate, so
 * the eraser never falls short of visible glyphs).
 */
const TEXT_WIDTH_PER_CHAR = 0.6;

export interface DrawnStamp {
  kind: "stamp";
  id: string;
  /** The page the mark resolved onto — the overlay clips each mark to ITS page's rect,
   *  `PdfReader`'s per-page-SVG behaviour: an unsplit stroke's overhang must not paint on the
   *  neighbouring page (it is stored page-local and would move nonsensically on a relayout). */
  page: number;
  x: number;
  y: number;
  glyph: string;
  fontPx: number;
}

export interface DrawnInk {
  kind: "ink";
  id: string;
  /** The page the mark resolved onto — the overlay clips each mark to ITS page's rect,
   *  `PdfReader`'s per-page-SVG behaviour: an unsplit stroke's overhang must not paint on the
   *  neighbouring page (it is stored page-local and would move nonsensically on a relayout). */
  page: number;
  /** SVG path data already in host pixels. */
  d: string;
  color: string;
  widthPx: number;
  opacity: number;
  /** True for a fountain stroke: `d` is a closed variable-width OUTLINE to be FILLED with
   *  `color` (SVG cannot vary a stroke's width along its length), not a centreline to stroke.
   *  `widthPx` is then unused by the renderer but kept for the hit-test's reach. */
  fill?: boolean;
}

export interface DrawnText {
  kind: "text";
  id: string;
  /** The page the mark resolved onto — the overlay clips each mark to ITS page's rect,
   *  `PdfReader`'s per-page-SVG behaviour: an unsplit stroke's overhang must not paint on the
   *  neighbouring page (it is stored page-local and would move nonsensically on a relayout). */
  page: number;
  x: number;
  y: number;
  text: string;
  fontPx: number;
}

export type DrawnMark = DrawnStamp | DrawnInk | DrawnText;

export interface RenderGeometry {
  staffSpacePx: number;
  /**
   * Per-PAGE pixels-per-staff-space — the per-page reader's addition, ABSENT on the single-engraving
   * reader (where one transform means one scale everywhere and the scalar above is the whole answer,
   * so every existing call site is unchanged). When present, `staffSpacePxAt(g, point.page)` is used
   * for engraved (`px`) marks so a page rendered at its own note size scales its marks by ITS own
   * staff space. Mirrors `LayoutSnapshot.staffSpacePxByPage`; the pair are built together. */
  staffSpacePxByPage?: readonly number[];
  /** Each page's top-left inside the host, in host pixels. */
  pageOrigins: readonly { x: number; y: number }[];
  /** The frozen page box in host pixels — what `pageFraction` points multiply by. */
  pageSizePx: { width: number; height: number };
}

/**
 * A resolved point, plus the scale that the mark's own units are expressed in, in host pixels.
 *
 * Returned together because they always travel together and because deriving the scale is the
 * step a call site would forget: for an engraved anchor a mark unit is a staff space, for a
 * pixel anchor it is a whole page width (x) or height (y) — non-uniform, which is why `scaleX`
 * and `scaleY` are separate rather than one number.
 */
interface Placed {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
}

function place(point: ScreenPoint, g: RenderGeometry): Placed | null {
  const origin = g.pageOrigins[point.page];
  if (!origin) return null;
  if (point.unit === "pageFraction") {
    return {
      x: origin.x + point.x * g.pageSizePx.width,
      y: origin.y + point.y * g.pageSizePx.height,
      scaleX: g.pageSizePx.width,
      scaleY: g.pageSizePx.height,
    };
  }
  // A staff space is this PAGE's staff space: the scalar on the single-engraving reader, the page's
  // own value on the per-page reader (whose boxes are remapped to the same scale). Engraved marks
  // are isotropic (staff spaces are square), so one value drives both axes.
  const ss = staffSpacePxAt(g, point.page);
  if (!(ss > 0)) return null;
  return { x: origin.x + point.x, y: origin.y + point.y, scaleX: ss, scaleY: ss };
}

/**
 * What `drawMarks` produced, and what it could not.
 *
 * `skipped` is returned rather than merely documented because "the caller counts the
 * difference" is a comment a caller can — and did — fail to honour: `MarkOverlay` reported
 * only `placeAnchored`'s skips, so a mark dropped HERE was invisible AND reported as zero
 * skipped. That is the exact shape of failure this feature cannot have. Handing the list back
 * makes the omission impossible to miss.
 */
export interface DrawResult {
  drawn: DrawnMark[];
  /** Marks that resolved to a point but could not be turned into anything drawable. */
  skipped: Mark[];
}

/**
 * Convert marks that `placeAnchored` resolved into drawing instructions.
 *
 * A mark whose PAGE is not in `pageOrigins` is dropped here rather than clamped to page 0 —
 * the same discipline `anchors.ts` applies for the same reason. That is reachable in normal
 * use: `pageOrigins` is measured from the DOM after a render, so a progressive or partial
 * render can legitimately have fewer page origins than the snapshot has pages.
 *
 * DISPATCH IS EXHAUSTIVE-BY-NAME, never an `else`. `markDoc.parseDoc` deliberately preserves
 * a mark kind this build does not know — that is its forward-compatibility guarantee, so a
 * teacher on a newer build cannot destroy a student's marks by opening them on an older one.
 * An `else` branch here treated that unknown kind as ink and read `.points` off it, throwing
 * inside the overlay's render and taking the whole score view down: the renderer crashing on
 * exactly the input the storage layer promises to carry. Unknown kinds are skipped and
 * counted instead, which is what `exportPdf` and `PdfReader` already do for the same union.
 */
export function drawMarks(
  placed: readonly { item: Mark; point: ScreenPoint }[],
  g: RenderGeometry,
): DrawResult {
  const out: DrawnMark[] = [];
  const skipped: Mark[] = [];
  // Render order is DOCUMENT (chronological) order, exactly as the array arrives — the raster
  // surface's rule ("No per-kind sorting", PdfReader.marksByPage): laying tape covers whatever
  // was already there, and a pen stroke drawn AFTER the tape lands on top of it. A tape-first
  // sort was tried on the raster surface and reverted as backwards — tape could then never
  // cover the user's own earlier ink, its primary use.
  for (const { item, point } of placed) {
    const p = place(point, g);
    if (!p) {
      skipped.push(item);
      continue;
    }
    if (item.kind === "stamp") {
      out.push({
        kind: "stamp",
        id: item.id,
        page: point.page,
        x: p.x,
        y: p.y,
        glyph: STAMP_GLYPHS[item.symbol] ?? "?",
        // `p.scaleX` IS this page's staff space for an engraved (`px`) anchor — which every stamp
        // has (`pointToAnchor(..., "note")` never returns a pixel anchor) — so this is the scalar
        // `staffSpacePx` on the normal reader and the page's own value on the per-page one.
        fontPx: STAMP_SIZE_STAFF_SPACES * p.scaleX,
      });
    } else if (item.kind === "text") {
      out.push({
        kind: "text",
        id: item.id,
        page: point.page,
        x: p.x,
        y: p.y,
        text: item.text,
        fontPx: item.size * p.scaleY,
      });
    } else if (item.kind === "ink" || item.kind === "tape") {
      // Stroke points are stored RELATIVE to the anchor origin, in the anchor's units — so the
      // resolved point is the stroke's origin, not one of its samples.
      const pts: MarkPt[] = Array.isArray(item.points)
        ? item.points.map((q) => ({ x: p.x + q.x * p.scaleX, y: p.y + q.y * p.scaleY }))
        : [];
      const widthPx = item.width * p.scaleX;
      // A fountain stroke with pressures renders as a FILLED variable-width outline — the same
      // dispatch `PdfReader.MarkShape` makes. Without pressures (an older mark, a region-anchor
      // fallback) it degrades to the constant-width centreline below.
      if (item.kind === "ink" && item.tool === "fountain" && Array.isArray(item.pressures)) {
        const d = fountainOutline(pts, item.pressures, widthPx);
        if (!d) {
          skipped.push(item);
          continue;
        }
        out.push({
          kind: "ink",
          id: item.id,
          page: point.page,
          d,
          color: item.color,
          widthPx,
          opacity: 1,
          fill: true,
        });
        continue;
      }
      const d = toPath(pts);
      if (!d) {
        skipped.push(item);
        continue;
      }
      out.push({
        kind: "ink",
        id: item.id,
        page: point.page,
        d,
        color: item.color,
        widthPx,
        // Tape is a fully-opaque cover-up strip, drawn exactly like fat ink (round caps read as
        // torn tape ends — `MarkShape`'s presentation, kept).
        opacity: item.kind === "ink" && item.tool === "highlighter" ? HIGHLIGHTER_OPACITY : 1,
      });
    } else {
      // A kind from a newer build. Preserved in storage, not drawn here — see above.
      skipped.push(item);
    }
  }
  return { drawn: out, skipped };
}

/**
 * The eraser's reach in HOST pixels — the fingertip, divided by the zoom and capped.
 *
 * Split out of `toMarkUnits` because a DRAG needs it before it has a mark to convert
 * against: a precision erase fills the gap between two pointer samples with overlapping
 * discs (`inkGeom.sweepDiscs`), and the spacing of those discs has to be a fraction of the
 * reach or the sweep leaves untouched islands of ink. Deriving it a second time at the call
 * site is exactly how the two would drift apart at the zoom where the cap bites.
 */
export function eraseReachHostPx(
  g: RenderGeometry,
  page: number,
  viewScale: number,
  /** The precision eraser's smaller bite — `erasePrecise.PRECISE_ERASE_SCALE`. 1 for the
   *  stroke eraser, which is the fingertip this constant was sized as. */
  reachScale = 1,
): number {
  // Fingertip -> host pixels. The cap is applied in host pixels because that is the space
  // the staff-space ceiling is expressed in.
  const v = Number.isFinite(viewScale) && viewScale > 0 ? viewScale : 1;
  const s = Number.isFinite(reachScale) && reachScale > 0 ? reachScale : 1;
  const wantedHostPx = (ERASE_RADIUS_CLIENT_PX * s) / v;
  // The staff-space cap is this mark's PAGE's staff space (scalar on the normal reader), so the
  // ceiling is the same fraction of the music on a big-note and a small-note page alike. It
  // scales with the reach too: a precision eraser zoomed far out must stay the smaller of the
  // two, or it would silently become the wider one at exactly the zoom where reach matters.
  const maxHostPx = ERASE_MAX_STAFF_SPACES * s * staffSpacePxAt(g, page);
  return maxHostPx > 0 ? Math.min(wantedHostPx, maxHostPx) : wantedHostPx;
}

/**
 * Host pixels -> the coordinate space one mark's own points live in.
 *
 * The inverse of the multiply above, and the function the eraser needs: `inkGeom.hitTest`
 * takes a point and a radius in the MARK's units and deliberately offers no pixel fallback, so
 * a caller that forgets to convert gets a dead eraser. This is that conversion, in one place,
 * so it cannot be got wrong per call site.
 */
export function toMarkUnits(
  hostPoint: { x: number; y: number },
  anchorPoint: ScreenPoint,
  g: RenderGeometry,
  /**
   * The CSS transform scale the layer is currently displayed at. Required, not optional: the
   * eraser reach is a fingertip on the GLASS, and a caller that forgets to pass the zoom gets
   * a reach that grows with it — which is how it silently deleted marks a screen-third away.
   */
  viewScale: number,
  /** See `eraseReachHostPx` — the precision eraser asks for a smaller bite. */
  reachScale = 1,
): { point: MarkPt; radius: number } | null {
  const p = place(anchorPoint, g);
  if (!p || !(p.scaleX > 0) || !(p.scaleY > 0)) return null;
  const hostPx = eraseReachHostPx(g, anchorPoint.page, viewScale, reachScale);
  return {
    point: { x: (hostPoint.x - p.x) / p.scaleX, y: (hostPoint.y - p.y) / p.scaleY },
    // The radius is a single number but the two axes can scale differently (a pixel anchor on a
    // non-square page). Use the SMALLER scale so the reach in the tighter axis is at least the
    // intended one — erring toward a slightly larger eraser, which is the safe direction here.
    radius: hostPx / Math.min(p.scaleX, p.scaleY),
  };
}

/**
 * The same conversion for the PRECISION eraser, which needs one thing more and one thing
 * different from `toMarkUnits`.
 *
 * MORE: `aspect`, the x-scale that makes the mark's space isotropic. On this surface most
 * marks are measured in staff spaces, which are square, and the aspect is 1 — but ink on a
 * FROZEN engraving is stored against a `pixel` anchor (see `splitStrokeToPixelInk`), whose
 * x is a fraction of the page WIDTH and y a fraction of its HEIGHT. Cutting a stroke in
 * that space without correcting it opens a gap ~41% wider than tall on an A4 page.
 *
 * DIFFERENT: the radius is expressed against the y-scale, not the smaller of the two.
 * `toMarkUnits` deliberately rounds the reach UP on an anisotropic anchor because an
 * object eraser that reaches slightly too far merely deletes what you were pointing at.
 * Here the radius IS the width of the gap the user watches open, so it has to be the true
 * one — and against the y-scale specifically, because that is the axis `aspect` leaves
 * alone (making one isotropic unit one page HEIGHT, the unit every other scalar on a pixel
 * anchor already uses — see `exportPdf`'s note on sizing against height).
 */
export function toMarkUnitsIso(
  hostPoint: { x: number; y: number },
  anchorPoint: ScreenPoint,
  g: RenderGeometry,
  viewScale: number,
  reachScale = 1,
): { point: MarkPt; radius: number; aspect: number } | null {
  const p = place(anchorPoint, g);
  if (!p || !(p.scaleX > 0) || !(p.scaleY > 0)) return null;
  const hostPx = eraseReachHostPx(g, anchorPoint.page, viewScale, reachScale);
  return {
    point: { x: (hostPoint.x - p.x) / p.scaleX, y: (hostPoint.y - p.y) / p.scaleY },
    radius: hostPx / p.scaleY,
    aspect: p.scaleX / p.scaleY,
  };
}

/**
 * Is `p` (in the mark's own units, relative to its anchor) close enough to erase `mark`?
 *
 * WHY THIS EXISTS: the overlay's eraser used to test `inkGeom.hitTest` directly, which only
 * accepts an `InkMark` — so it skipped every stamp, on the surface whose PRIMARY mark type IS
 * a stamp. A misplaced fingering could be drawn and then never removed once it fell out of the
 * undo window, and `types.ts` names object-level erase ("a 2 that should be a 3") as the whole
 * reason marks carry ids. `PdfReader` already routed all three kinds through `hitMarkPixel`;
 * this is the engraved-surface twin of it, and the two surfaces now agree on what an eraser is.
 *
 * No aspect correction here, unlike the pixel version: engraved marks are measured in staff
 * spaces, which are square by construction, so the space is already isotropic.
 */
export function hitMarkEngraved(mark: Mark, p: MarkPt, radius: number): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  const r = Number.isFinite(radius) && radius > 0 ? radius : 0;
  if (mark.kind === "ink") {
    if (!Array.isArray(mark.points)) return false;
    return hitTest(mark, p, r);
  }
  if (mark.kind === "tape") {
    // The same centreline-plus-width distance test as ink: `hitTest` reads only `points` and
    // `width`, both of which a tape mark carries in the same units.
    if (!Array.isArray(mark.points)) return false;
    return hitTest(mark as unknown as InkMark, p, r);
  }
  if (mark.kind === "stamp") {
    // The glyph is drawn centred on the anchor, so its box is symmetric about the origin.
    const half = STAMP_SIZE_STAFF_SPACES / 2;
    return Math.abs(p.x) <= half + r && Math.abs(p.y) <= half + r;
  }
  if (mark.kind === "text") {
    // Drawn from the anchor rightwards along the baseline — mirroring `drawMarks` above.
    const size = Number.isFinite(mark.size) && mark.size > 0 ? mark.size : 0;
    const w = Math.max(size, (mark.text?.length ?? 0) * size * TEXT_WIDTH_PER_CHAR);
    return p.x >= -r && p.x <= w + r && Math.abs(p.y) <= size / 2 + r;
  }
  // An unknown kind from a newer build: it is not drawn, so it cannot be pointed at.
  return false;
}

/** Which page of the frozen layout a host-pixel point falls on, or null if it is off every page. */
export function pageAtPoint(
  hostPoint: { x: number; y: number },
  g: RenderGeometry,
): number | null {
  for (let i = 0; i < g.pageOrigins.length; i++) {
    const o = g.pageOrigins[i];
    if (!o) continue;
    if (
      hostPoint.x >= o.x &&
      hostPoint.x <= o.x + g.pageSizePx.width &&
      hostPoint.y >= o.y &&
      hostPoint.y <= o.y + g.pageSizePx.height
    ) {
      return i;
    }
  }
  return null;
}

/**
 * One run of a freehand stroke that lies on a single frozen page, expressed EXACTLY as an
 * `InkMark` with a `pixel` anchor stores it: `anchor` is the run's first sample as a fraction of
 * that page, and `points` are the run's samples as fractions RELATIVE to that anchor (so the
 * first is always {0,0}). Feed straight to `simplify` and `onAdd`.
 */
export interface PixelInkSegment {
  page: number;
  anchor: MarkPt;
  points: MarkPt[];
}

/**
 * Turn a freehand stroke drawn over a FROZEN engraving into page-framed pixel ink.
 *
 * WHY INK ON THE ENGRAVED SURFACE IS ANCHORED TO THE PAGE, NOT A MEASURE. A `region` anchor pins
 * a whole stroke to one measure's barline, and `drawMarks` then draws every sample on THAT
 * measure's page (see `place`) — so a stroke drawn across several systems that straddle a page
 * turn is clipped to the anchor's page, the "my bracket got cut off" failure. It also drops
 * entirely when the first sample lands in a margin where `nearestMeasure` finds nothing. On a
 * FROZEN engraving the page never reflows (zoom is a CSS transform), so a `pixel` anchor — a
 * fraction of a fixed page, the same primitive `PdfReader` uses — is exact and cannot be clipped.
 *
 * This splits the stroke at page seams so each run lands on its OWN page: the common single-page
 * stroke yields exactly one segment, unchanged. Samples in an inter-page gap (off every page box)
 * carry the last page forward — a stroke that grazes a seam is kept, not dropped. A stroke that
 * never touches any page returns [], so the caller can fall back to a region anchor. Only valid
 * for a surface whose pages do not reflow; a reflow moves the music out from under fixed ink.
 */
export function splitStrokeToPixelInk(
  hostPoints: readonly MarkPt[],
  g: RenderGeometry,
): PixelInkSegment[] {
  const { width, height } = g.pageSizePx;
  if (!(width > 0) || !(height > 0)) return [];
  // Assign every sample to a page, filling gap samples from the last known page (a leading gap
  // takes the first known page, since `last` starts there).
  const raw = hostPoints.map((p) => pageAtPoint(p, g));
  const firstKnown = raw.find((v): v is number => v !== null);
  if (firstKnown === undefined) return [];
  const segments: PixelInkSegment[] = [];
  let last = firstKnown;
  for (let i = 0; i < hostPoints.length; i++) {
    const v = raw[i];
    if (v !== null) last = v;
    const origin = g.pageOrigins[last];
    if (!origin) continue; // page not rendered this pass — skip rather than misplace
    const nx = (hostPoints[i].x - origin.x) / width;
    const ny = (hostPoints[i].y - origin.y) / height;
    const seg = segments[segments.length - 1];
    if (seg && seg.page === last) {
      seg.points.push({ x: nx - seg.anchor.x, y: ny - seg.anchor.y });
    } else {
      segments.push({ page: last, anchor: { x: nx, y: ny }, points: [{ x: 0, y: 0 }] });
    }
  }
  return segments;
}
