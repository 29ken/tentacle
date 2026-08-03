/**
 * The frozen page: one engraving, laid out once, and the arithmetic that turns zoom into a
 * viewport transform instead of a re-layout.
 *
 * WHY FREEZING IS THE LOAD-BEARING CHANGE: `ScoreView` used to do `osmd.zoom = z;
 * osmd.render()` on every zoom step, and OSMD derives its page width from the container —
 * `sheet.pageWidth = containerPx / zoom / UnitInPixels` (verified in the 1.9.9 bundle). So the
 * engraving reflowed on every pinch AND on every rotation: measures moved between systems,
 * systems moved between pages, and every pixel in the layout changed. Nothing anchored to that
 * layout can hold still, which is exactly the problem `annot/anchors.ts` exists to solve — but
 * anchors only pay off if the layout stops moving for reasons that are not the user's edits.
 *
 * The fix is to take the container out of the equation. We render into a host of an EXPLICIT
 * pixel width, so `pageWidth` in engraving units is a constant we choose rather than a
 * consequence of the device, and we hand OSMD a concrete `pageFormat` so it genuinely
 * paginates instead of producing one endless strip. What comes out is a deterministic,
 * device-independent engraving: the same score breaks at the same measures on a phone, an
 * iPad and a desktop. Zoom is then a CSS transform over that fixed surface — free, continuous,
 * and incapable of moving a mark relative to its note, because it moves the mark and the note
 * by the same factor.
 *
 * WHAT THIS COSTS, stated plainly: the score no longer reflows to the device width. On a phone
 * you now read a page and pan, rather than reading a phone-shaped reflow of the music. That is
 * the deliberate trade — it is what page turns, publisher breaks and stable annotation all
 * require, and it is what every PDF-based reader this audience already uses does.
 *
 * EVERYTHING HERE IS PURE ARITHMETIC over numbers a caller measured. No DOM, no OSMD, so the
 * one calculation that decides whether the sheet fills the screen or sits in a corner is
 * testable in node.
 */

/**
 * OSMD's engraving unit in pixels at zoom 1 (`EngravingRules.UnitInPixels`, default 10).
 *
 * Mirrored here rather than read off the instance because every number below is chosen
 * against it, and a silent change in OSMD's default would otherwise re-scale the page without
 * anything in this module noticing. `ScoreView` asserts the real value matches.
 */
export const OSMD_UNIT_PX = 10;

/**
 * One OSMD unit, measured in staff spaces (the gap between two staff lines).
 *
 * OSMD engraves a 5-line staff 4 units tall, so a unit IS a staff space. `anchors.ts` stores
 * every mark offset in staff spaces, so this is the conversion between the two coordinate
 * systems and it is written down rather than assumed at three call sites.
 */
export const STAFF_SPACES_PER_OSMD_UNIT = 1;

/**
 * The frozen page WIDTH, in engraving units — the single number that sets note SIZE and how
 * many measures land on a line. Fewer units → a bigger staff and fewer, wider measures.
 *
 * **This is a tunable knob Ken should calibrate on a real iPad — not a settled fact.** It was
 * 100, chosen to reproduce printed A4 density (~103 staff spaces across a ~180mm live area).
 * That was the wrong target: printed density is sized for paper held at reading distance, and on
 * a retina iPad on a stand at arm's length it reads as small — which is exactly the feedback we
 * got ("notes are really small"). Worse, the reader now fits ONE WHOLE PAGE (see
 * `fitPageContain`), and containing a tall A4 page inside a squarish iPad shrinks it further, so
 * printed density and one-page reading fought each other.
 *
 * 72 makes the staff ~1.4x printed: on a 13-inch iPad held upright, one contained page shows a
 * staff space of roughly 13–14 CSS px (printed is ~9 CSS px at 2x), which reads comfortably for
 * a student, and a short piece like Twinkle spreads over more of the page instead of sitting
 * tiny at the top. A phone gets proportionally bigger notes too. The exact value wants an eye on
 * the device — if it reads too large or too small, this is the one number to move, and nothing
 * else has to change with it: capacity-based pagination measures the real render, and every mark
 * offset is in staff spaces, so both track the engraving automatically.
 */
export const FROZEN_PAGE_WIDTH_UNITS = 72;

/**
 * The user-pickable engraving SIZES — each is a page width in engraving units (see
 * `FROZEN_PAGE_WIDTH_UNITS` for what the number means; FEWER units = a BIGGER staff and fewer
 * measures per line). "S" is the smallest notes / most measures per page; "XL" the largest.
 *
 * A short, fixed preset list on purpose: every size is a deterministic, testable layout — the
 * same score re-flows to the same measures-per-page for everyone on that size — and the lock
 * that pixel-anchored ink puts on a score ("locked at size M") names one of exactly four
 * layouts rather than a free number. "L" (72) is the Ken-calibrated default the constant above
 * documents; changing THAT constant re-calibrates the default and the L preset together.
 */
export const ENGRAVING_SIZES = [
  { key: "S", units: 100 },
  { key: "M", units: 85 },
  { key: "L", units: FROZEN_PAGE_WIDTH_UNITS },
  { key: "XL", units: 58 },
] as const;
export type EngravingSizeKey = "S" | "M" | "L" | "XL";

/** The size every surface starts on — L, today's calibrated look. */
export const DEFAULT_ENGRAVING_SIZE: EngravingSizeKey = "L";

/**
 * The page width in units for a size key. Falls back to L (the default engraving) for any
 * value that is not a preset — a corrupt stored key must degrade to today's look, never to
 * an un-engraveable page.
 */
export function unitsForSize(key: EngravingSizeKey | string | null | undefined): number {
  const hit = ENGRAVING_SIZES.find((s) => s.key === key);
  return hit ? hit.units : FROZEN_PAGE_WIDTH_UNITS;
}

/** The next size in the cycle S→M→L→XL→S — the top-bar button's tap order. */
export function nextEngravingSize(key: EngravingSizeKey): EngravingSizeKey {
  const i = ENGRAVING_SIZES.findIndex((s) => s.key === key);
  // An unknown key lands on the first preset — the cycle stays total.
  return ENGRAVING_SIZES[(i + 1) % ENGRAVING_SIZES.length].key;
}

/**
 * The legibility band a DERIVED size may land in, in engraving units (page width).
 *
 * These only bind the auto-fit path (`unitsToFit`), where a user's hand-edited page turns pick
 * the size instead of a preset — a preset is by construction already legible. Both are stated as
 * units so they read on the same scale as `ENGRAVING_SIZES` (S=100 … XL=58): FEWER units = a
 * BIGGER staff, MORE units = a smaller, denser one.
 *
 * MIN (48) is a hair below XL (58), the largest-note preset: past this the page holds only a
 * measure or two and a single bar fills the glass, which stops reading as a page. It is the
 * ceiling on note SIZE, the floor on units — so a piece whose fullest hand-set page is nearly
 * empty gets big notes, but never grotesque ones.
 *
 * MAX (150) is ~1.5× S (100), the densest preset: past this the staff is smaller than a printed
 * part read at arm's length on a stand (see `FROZEN_PAGE_WIDTH_UNITS` — the frozen page is sized
 * ~1.4× print precisely because print is too small here), so it is the floor on note size. A
 * user page too crammed to fit even at 150 units simply overflows a hair rather than becoming
 * unreadable — the honest failure, and the one the epsilon guard in `ScoreView` settles on.
 */
export const MIN_ENGRAVING_UNITS = 48;
export const MAX_ENGRAVING_UNITS = 150;

/** Hold a derived page width inside the legibility band above. */
export const clampEngravingUnits = (units: number): number =>
  Math.min(MAX_ENGRAVING_UNITS, Math.max(MIN_ENGRAVING_UNITS, units));

/**
 * The page width in units at which `targetMeasures` would fill a page, given that `currentUnits`
 * currently fits `currentCapacityMeasures` — the arithmetic behind "one size that fits the user's
 * fullest hand-edited page".
 *
 * THE MODEL is that a page's measure CAPACITY scales as units². The units knob is the page width:
 * widening it by a factor k both widens every system (so ~k more measures land on a line) AND —
 * because the whole page is then fitted to the same viewport — shrinks the staff by ~1/k, so ~k
 * more lines fit the page height. Two independent ~k gains multiply to ~k² more measures on the
 * page. So to move capacity from `C` to a wanted `M`, scale units by sqrt(M/C). MORE target
 * measures ⇒ more units ⇒ a smaller staff; FEWER ⇒ bigger — which is exactly "dense pages get
 * smaller notes, sparse pages get bigger ones".
 *
 * PURE and total: any non-finite or non-positive input (a capacity of zero, a score that measured
 * nothing) has no defensible answer, so the current size is returned untouched — only ever clamped
 * into the legibility band, so a corrupt input can never widen the page off the readable scale.
 * `target === capacity` returns the current units (times the clamp), the identity every caller
 * relies on to detect "already fits".
 */
export function unitsToFit(
  currentUnits: number,
  currentCapacityMeasures: number,
  targetMeasures: number,
): number {
  const ok = (n: number): boolean => Number.isFinite(n) && n > 0;
  if (!ok(currentUnits) || !ok(currentCapacityMeasures) || !ok(targetMeasures)) {
    return clampEngravingUnits(ok(currentUnits) ? currentUnits : FROZEN_PAGE_WIDTH_UNITS);
  }
  return clampEngravingUnits(currentUnits * Math.sqrt(targetMeasures / currentCapacityMeasures));
}

/**
 * The page shape handed to `osmd.setPageFormat`.
 *
 * OSMD derives page HEIGHT as `pageWidth / aspectRatio` and only paginates at all when the
 * format is not the default `Endless` — with Endless it emits one unbounded strip, which is
 * why page breaks, page turns and any per-page anchor were impossible before. A4 portrait
 * because that is what the printed part on the stand is, and because a portrait page turns
 * roughly once per system-group, which is what the turn heuristic in `pageBreaks.ts` prices.
 */
export const FROZEN_PAGE_FORMAT = "A4_P";

/**
 * Pixels per engraving unit in the frozen rendering, expressed as an OSMD zoom.
 *
 * THE TRADEOFF, honestly: because the page width in UNITS is pinned above, this constant no
 * longer affects the engraving at all — the same measures land on the same systems at any
 * value. What it sets is the pixel size of the surface the viewport transform starts from.
 * With the SVG backend the notation is vector, so scaling UP stays geometrically sharp; what
 * is not free is that WKWebView rasterises the composited layer at (base size x current
 * transform scale), and this app already had to cap the PDF reader's canvas at ~12M pixels to
 * survive that. At 2.0 a page is 2000 x 2828px = 5.7M pixels of layer at 1:1, leaving real
 * headroom to zoom in before the compositor is under the pressure the PDF path hit. Going
 * lower saves memory but starts to show coordinate quantisation in the marks overlay (mark
 * offsets are stored in staff spaces and rendered in these pixels); going higher buys nothing
 * a vector backend cannot already do. Ken should tune this against a real iPad if the reader
 * ever feels heavy — nothing else has to change with it.
 */
export const CANONICAL_SCALE = 2;

/**
 * The frozen page width in canonical pixels — the host element's fixed width.
 *
 * Parameterized by the page width in UNITS (the size knob): a size's canonical surface is
 * `units × 20px` wide, and the on-screen note size falls out of the viewport fit — a viewport
 * shows the whole page either way, so fewer units across it means each unit (staff space) is
 * bigger on the glass. The default is L, so every caller that does not choose a size renders
 * exactly what it always did.
 */
export const frozenPageWidthPx = (units: number = FROZEN_PAGE_WIDTH_UNITS): number =>
  units * OSMD_UNIT_PX * CANONICAL_SCALE;

/**
 * Pixels per staff space in the frozen rendering. The scale every anchor offset multiplies by.
 *
 * Deliberately NOT a function of the engraving size: the size knob changes how many units span
 * the PAGE, not how many pixels a unit is drawn at — OSMD renders every size at the same
 * `CANONICAL_SCALE`, so a staff space is the same 20 canonical px on S and XL alike, and a mark
 * offset stored in staff spaces converts identically whatever size the score is locked at. The
 * on-screen difference between sizes comes entirely from the viewport fit over a narrower or
 * wider page.
 */
export const frozenStaffSpacePx = (): number =>
  OSMD_UNIT_PX * CANONICAL_SCALE * STAFF_SPACES_PER_OSMD_UNIT;

/**
 * How far in and out the viewport transform may go, as multiples of "the page fits the width".
 *
 * Expressed relative to page-fit rather than as absolute scales because that is the only
 * bound that means the same thing on a phone and a desktop: 1.0 is always "I can see the whole
 * width of the page", 4.0 is always "a quarter of the page width fills the screen", which on
 * any device is about two bars — the working distance for writing in a fingering. The old
 * viewer capped manual zoom at a fixed 2.0 because each step cost a full re-layout and going
 * further was unusable; a transform costs nothing, so the cap can be set by what is useful.
 * The floor is the FIT itself — 1.0, never smaller than the page as laid out (Ken, matching the
 * PDF reader, whose pages cannot be pinched below their reading fit). Sub-fit zoom only ever
 * showed an illegible page floating in grey; the PDF reader never allowed it and the two readers
 * should not disagree about what the smallest useful view is.
 */
export const MIN_VIEW_FACTOR = 1;
export const MAX_VIEW_FACTOR = 4;

/** A rectangle in pixels. Structurally what OSMD hands back and what the snapshot stores. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * Smallest box containing them all, or null if none is usable.
 *
 * null rather than a zero box: callers divide by the width to compute a fit scale, and a zero
 * box would silently produce Infinity and a sheet scaled off the screen. There is no sensible
 * fit for "nothing was drawn", so it has to be a value the caller must handle.
 */
export function unionBox(boxes: readonly Box[]): Box | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const b of boxes) {
    if (!finite(b.x) || !finite(b.y) || !finite(b.width) || !finite(b.height)) continue;
    seen = true;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  if (!seen) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * A hair of slack on every fit, so settling on a computed scale never trips the scroll bar.
 *
 * Inherited from the old auto-fit (`osmdView.FIT_MARGIN`) and kept at the same value for the
 * same reason: the fit is computed from a measured container whose padding and scrollbar
 * gutter are themselves measured, and being one pixel over turns "fits" into "scrolls".
 */
const FIT_SLACK = 0.98;

/** The transform scale at which the frozen PAGE fills the available width. `units` picks the
 *  engraving size (default L — the constant page every existing caller expects). */
export function fitPageScale(
  availWidthPx: number,
  units: number = FROZEN_PAGE_WIDTH_UNITS,
): number | null {
  if (!finite(availWidthPx) || availWidthPx <= 0) return null;
  return (availWidthPx * FIT_SLACK) / frozenPageWidthPx(units);
}

/** A4 portrait aspect (height / width), the shape of the frozen page (`FROZEN_PAGE_FORMAT`). */
export const FROZEN_PAGE_ASPECT = Math.SQRT2;

/**
 * The reading fit: the largest scale at which ONE WHOLE PAGE fits the viewport — the smaller of
 * the width and height terms.
 *
 * Why not `fitPageScale` (width only): an A4 page fitted to the width is ~1.41x as tall as it
 * is wide, so on any viewport that is not tall-and-narrow — an iPad held upright, a landscape
 * window — the page runs off the bottom and the top of the NEXT page shows above the fold. The
 * reader then sits at "one and a half pages", which is exactly the complaint this fixes.
 * Containing the page shows exactly one, matching every page-based reader this audience already
 * uses, and the pinch transform is what you reach for to read closer. On a tall narrow phone the
 * width term is still the smaller of the two, so phone reading — fill the width, scroll the
 * length — is unchanged, which is the behaviour `frozenLayout`'s header describes.
 */
export function fitPageContain(
  availWidthPx: number,
  availHeightPx: number,
  units: number = FROZEN_PAGE_WIDTH_UNITS,
): number | null {
  if (!finite(availWidthPx) || !finite(availHeightPx)) return null;
  if (availWidthPx <= 0 || availHeightPx <= 0) return null;
  const pageW = frozenPageWidthPx(units);
  const pageH = pageW * FROZEN_PAGE_ASPECT;
  return Math.min((availWidthPx * FIT_SLACK) / pageW, (availHeightPx * FIT_SLACK) / pageH);
}

/**
 * The two-page SPREAD fit: the largest scale at which one whole ROW — two portrait pages side
 * by side — fits the viewport. 2×A4 is aspect ~1.41 wide against a landscape iPad's ~1.33, so
 * this fills nearly the whole screen with notes at printed-part density; the very reason the
 * spread is the landscape default (see `useSheetPrefs.landscapeSpread`).
 */
export function fitSpreadContain(
  availWidthPx: number,
  availHeightPx: number,
  units: number = FROZEN_PAGE_WIDTH_UNITS,
): number | null {
  if (!finite(availWidthPx) || !finite(availHeightPx)) return null;
  if (availWidthPx <= 0 || availHeightPx <= 0) return null;
  const pageW = frozenPageWidthPx(units);
  const pageH = pageW * FROZEN_PAGE_ASPECT;
  return Math.min((availWidthPx * FIT_SLACK) / (pageW * 2), (availHeightPx * FIT_SLACK) / pageH);
}

/**
 * WHICH reading fit a surface gets — and, first, whether it may measure the HEIGHT at all.
 *
 * Every contain fit above divides by `availHeightPx`. That is only a legitimate input where the
 * reader owns a scrollport of its own, which is the immersive (fullscreen) reader and nothing
 * else. The INLINE surfaces — the scales sheet, the play-along sheet — are auto-height: their box
 * is exactly as tall as the engraving inside it, so there the height is an OUTPUT of the fit, not
 * an input to it. Feeding it back in has no fixed point: a smaller fit makes a shorter box makes a
 * smaller fit, and since each pass re-measures, it re-enters a few pixels shorter every time until
 * React tears the tree down with "Maximum update depth exceeded" — the Scales screen's "Something
 * went wrong". Inline therefore fits the WIDTH and lets the box scroll, which is exactly what it
 * did before the whole-page reading fit arrived (and what that fix, aimed at "1.5 pages" in the
 * READER, never meant to change).
 *
 * A named function with a test, rather than a conditional buried in a resize handler, for the
 * reason `liveStageScale` gives: buried, it was possible to get wrong and impossible to notice.
 */
export function readingFitScale(
  surface: { immersive: boolean; spread: boolean; horizontal: boolean },
  availWidthPx: number,
  availHeightPx: number,
  units: number = FROZEN_PAGE_WIDTH_UNITS,
): number | null {
  // Inline: the width is the only honest measure — see above.
  if (!surface.immersive) return fitPageScale(availWidthPx, units);
  // Immersive landscape, spread ON: one whole ROW, two pages, an open book.
  if (surface.spread) return fitSpreadContain(availWidthPx, availHeightPx, units);
  // Immersive landscape, spread OFF: HALF PAGE — fill the width and scroll down it. Sideways
  // turns are the exception (the turn gate would claim every drag), so those contain instead.
  if (availWidthPx > availHeightPx && !surface.horizontal) return fitPageScale(availWidthPx, units);
  // Immersive portrait: ONE WHOLE PAGE — the "1.5 pages" fix.
  return fitPageContain(availWidthPx, availHeightPx, units);
}

/**
 * The transform scale at which the DRAWN CONTENT fills the section — the live-stage fit.
 *
 * Content, not page, and that distinction is the whole reason this is a separate function. A
 * one-octave scale occupies the top eighth of an A4 page; fitting the PAGE to the live stage
 * would render that scale postage-stamp sized, which is precisely the "sitting tiny at the
 * top" failure the auto-fit was written to cure. Fitting its bounding box instead spreads it
 * across the stage, and for a long score the box is taller than the stage so the scale comes
 * out below 1 and the caller's clamp leaves it scrolling as before.
 *
 * Note what has disappeared relative to the old implementation: there is no render-measure-
 * bisect loop. That loop existed only because changing the zoom changed the layout, so the
 * fit had to be searched for. With the layout frozen the answer is one division and it is
 * exact — which also deletes the whole class of blank-sheet failures that came from an
 * over-aggressive fit zoom making OSMD lay out into a pathologically narrow page.
 */
export function fitContentScale(
  availWidthPx: number,
  availHeightPx: number,
  content: Box | null,
): number | null {
  if (!content || content.width <= 0 || content.height <= 0) return null;
  if (!finite(availWidthPx) || !finite(availHeightPx)) return null;
  if (availWidthPx <= 0 || availHeightPx <= 0) return null;
  return Math.min(
    (availWidthPx * FIT_SLACK) / content.width,
    (availHeightPx * FIT_SLACK) / content.height,
  );
}

/**
 * The scale the LIVE STAGE should use: the content fit, but never smaller than the page fit.
 *
 * "Only ever ENLARGES" is the rule, and it is the one the previous `fitToSection` documented
 * and this rewrite lost. `fitContentScale` takes the MINIMUM of the width and height terms, so
 * for any real piece — where the first page is a full page of music taller than a live stage —
 * the height term wins and the sheet would be scaled DOWN below reading size the moment the
 * user presses play, mid-performance. (clampView's floor — now the page fit itself,
 * MIN_VIEW_FACTOR = 1 — forbids that shrink too; the Math.max here keeps the only-enlarges rule
 * stated at the site that owns it rather than leaning on the caller's clamp.)
 *
 * Shrinking is never the right answer here. A score too tall for the stage is simply long, and
 * the correct behaviour for a long score is to stay at reading size and SCROLL, cursor-followed
 * — which is what it did before. The enlarge case is real but narrow: a one-octave scale
 * occupies the top eighth of a page, and spreading it across the stage is what this fit exists
 * for. Taking the max serves both, and is why this is a named function with a test rather than
 * a `Math.max` buried in a resize handler where it was possible to leave it out.
 */
export function liveStageScale(pageFit: number, contentFit: number | null): number {
  if (!finite(pageFit) || pageFit <= 0) return pageFit;
  if (contentFit === null || !finite(contentFit) || contentFit <= 0) return pageFit;
  return Math.max(pageFit, contentFit);
}

/** Clamp a transform scale to the factor bounds around `fit` (the page-fit scale). */
export function clampView(scale: number, fit: number): number {
  if (!finite(scale) || !finite(fit) || fit <= 0) return fit > 0 ? fit : 1;
  return Math.min(fit * MAX_VIEW_FACTOR, Math.max(fit * MIN_VIEW_FACTOR, scale));
}

/**
 * The percentage shown in the toolbar: 100% means the page fits the width.
 *
 * Deliberately NOT the old "OSMD zoom x 100". That number named an engraving scale, and now
 * there is only one engraving scale and the user cannot change it, so reporting it would be
 * reporting a constant. Page-fit is the reference every page-based reader uses and the only
 * one that means the same thing across devices.
 */
export const viewPercent = (scale: number, fit: number): number =>
  fit > 0 ? Math.round((scale / fit) * 100) : 100;

/**
 * Keep the point under the fingers still while the scale changes.
 *
 * Returns the scroll offset the container needs after the scale changes from `from` to `to`,
 * given where the focal point sits inside the container's viewport. Without this a pinch
 * zooms about the container's top-left and the passage the user was looking at slides off the
 * screen — the single most noticeable difference between a reader that feels direct and one
 * that feels like it is fighting you. Pure so the fiddly algebra is pinned by a test rather
 * than by pinching an iPad.
 */
export function scrollForZoom(
  scroll: { left: number; top: number },
  focalInViewport: { x: number; y: number },
  from: number,
  to: number,
): { left: number; top: number } {
  if (!finite(from) || from <= 0 || !finite(to) || to <= 0) return scroll;
  const ratio = to / from;
  return {
    left: (scroll.left + focalInViewport.x) * ratio - focalInViewport.x,
    top: (scroll.top + focalInViewport.y) * ratio - focalInViewport.y,
  };
}
