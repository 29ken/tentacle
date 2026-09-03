/**
 * How a mark on a raster page becomes pixels — on screen, and burned into an exported PDF.
 *
 * WHY THE GEOMETRY AND THE EXPORT LIVE IN ONE MODULE: they are the same question asked
 * twice. The reader draws marks into an SVG overlay; the exporter draws them into a
 * canvas; the eraser decides which one your finger is on. If those three disagree by even
 * a little, the failure is invisible in the app and only shows up in the file the student
 * emailed their teacher — ink an eighth of an inch off its note, a fingering that vanished
 * on export. Keeping the sizing rules, the stamp artwork and the hit test in a single
 * tested module makes disagreement impossible rather than unlikely: the SVG overlay and
 * the canvas flattener consume the SAME descriptors, so what is exported is what was seen.
 *
 * WHY PIXEL ANCHORS NEED NO APOLOGY HERE. `types.ts` ranks `pixel` last because engraved
 * notation re-lays-out under a mark. A scan does not: it is a photograph, its content is
 * fixed, and a normalised 0..1 coordinate on it stays correct across zoom, rotation and
 * device pixel ratio by construction. On this surface pixel anchoring is not a fallback,
 * it is the right answer.
 *
 * THE ONE ASYMMETRY WORTH KNOWING: a point is normalised PER AXIS (x by page width, y by
 * page height — see `pointToAnchor`), so positions round-trip exactly through any page
 * box. But a stroke width, a font size and a stamp size are single scalars with no axis,
 * so they are all fractions of the page HEIGHT (`SCALARS_ARE_PAGE_HEIGHT_FRACTIONS`). That
 * choice has to be made identically everywhere or a highlighter drawn on screen exports
 * thinner than it looked, which is why it is stated once, here, and never re-derived.
 *
 * === THE EXPORT TRADEOFF, STATED HONESTLY ===
 *
 * `exportAnnotatedPdf` RASTERISES. Each page is re-rendered to a bitmap at
 * `EXPORT_LONG_EDGE_PX`, the marks are painted on top, and the result is JPEG-encoded and
 * wrapped by `scan/pdfEncode.ts`. This is lossy and it is bigger: selectable text,
 * embedded fonts, vector line art and any bookmarks in the original are gone, replaced by
 * a photograph of them, and a text-heavy PDF can grow several times over.
 *
 * That is the right trade for the job this does — "email my teacher the bowings" — for
 * three reasons, in order of weight:
 *
 *  1. The alternative is a PDF parser. Appending a vector overlay to the ORIGINAL file
 *     without a dependency sounds cheap and is not: it means reading the existing xref
 *     (classic tables AND xref streams), walking the page tree through inherited
 *     attributes, decompressing object streams to find the page objects, merging into a
 *     /Contents that may be an array or a single stream, unioning /Resources without
 *     colliding with existing names, and honouring /Rotate and a /CropBox that need not
 *     start at the origin. Getting any of that subtly wrong produces a file that opens
 *     fine in one reader and blank in another — the worst possible failure for something
 *     whose entire purpose is to be opened by someone else.
 *  2. The content is already a photograph. These pages are scans (IMSLP captures and
 *     camera scans); there is no selectable text to lose. The loss this trade names is
 *     real in principle and close to zero on the actual corpus.
 *  3. It reuses a writer this repo already trusts. `jpegPagesToPdf` embeds JPEG streams
 *     verbatim via /DCTDecode and is pinned by its own structural tests.
 *
 * If a later stage needs true vector overlay on born-digital PDFs, that is a new module
 * with a real parser behind it, not a tweak to this one.
 */
import { marksOnPage } from "./markDoc.ts";
import { hitTest as inkHitTest, smooth } from "./inkGeom.ts";
import { fountainRing } from "./fountain.ts";
import { jpegPagesToPdf, type JpegPage } from "../scan/pdfEncode.ts";
import { type InkMark, type Mark, type MarkDoc, type MarkPt, type StampSymbol, type TapeMark, type TextMark } from "./types.ts";

// --- sizing conventions ------------------------------------------------------

/**
 * Documentation constant: every scalar size on a pixel anchor (ink width, text size,
 * stamp size, eraser radius) is a fraction of the page's HEIGHT, never its width and never
 * its diagonal.
 *
 * Height rather than width because sheet music is read portrait and its legibility scale —
 * staff height, the size a fingering is printed at — tracks the long edge. Height rather
 * than the diagonal because the diagonal has no physical meaning on the page and would
 * make the same mark a different size on A4 and Letter.
 *
 * Exported only so a reader of a call site can find this note; nothing branches on it.
 */
export const SCALARS_ARE_PAGE_HEIGHT_FRACTIONS = true;

/**
 * Long edge, in pixels, each page is re-rendered at for export.
 *
 * Deliberately the same 2200 the camera-scan pipeline caps at (`scan/pipeline.ts` MAX_EDGE)
 * and for the same reason: a portrait page 2200px tall is ~260dpi, comfortably past the
 * ~200dpi where staff lines, ledger lines and accidentals stop being reliably legible when
 * a teacher zooms in. Below that the export starts to look like a fax; above it we are
 * photographing paper texture and paying for it in a file that has to travel by email.
 *
 * Matching the scan pipeline is not a coincidence worth breaking — a camera scan exported
 * back out should not be resampled to a different resolution than it was captured at.
 */
export const EXPORT_LONG_EDGE_PX = 2200;

/**
 * Hard ceiling on one exported page's pixel area.
 *
 * Same failure this project already guards in `PdfReader` (MAX_CANVAS_PX): iOS/WKWebView
 * refuses to allocate a canvas past roughly 16.7M px and does so SILENTLY — getContext()
 * still returns a context, drawing reports no error, and the page comes out BLANK. An
 * export is worse than a view here, because a blank page is written into a file the user
 * then sends to someone else without necessarily looking at it first. 12M leaves headroom
 * under the platform limit; a page long enough to reach it comes out slightly soft, which
 * beats coming out empty.
 */
export const EXPORT_MAX_PAGE_PX = 12_000_000;

/**
 * JPEG quality for exported pages.
 *
 * 0.85 rather than the reader's 0.92: the reader's cache is throwaway pixels that never
 * leave the device, whereas this file gets emailed. At 0.85 a 2200px sheet-music page is
 * visually indistinguishable (high-contrast black-on-white line art is the easy case for
 * DCT) while landing meaningfully smaller, and the marks are drawn AFTER rasterisation so
 * they are compressed once, not twice.
 */
export const EXPORT_JPEG_QUALITY = 0.85;

/**
 * Height of a stamp, as a fraction of the page height.
 *
 * A PEDAGOGY/LEGIBILITY CHOICE, not a technical one. Engraved fingerings print at roughly
 * 0.012 of an A4 page's height. Stamps are set larger, at 0.018, on purpose: these are
 * placed by a finger on a screen showing the page at well under full size, and a mark the
 * user cannot confidently see at reading zoom is one they place twice. It is also the size
 * at which a bow sign stays unambiguous after JPEG compression. Ken should feel free to
 * move this — it is a taste knob, and it is the only thing controlling stamp size.
 */
export const STAMP_HEIGHT_FRACTION = 0.018;

/**
 * Width of a NEW pen stroke, as a fraction of the page height.
 *
 * 0.0025 is ~0.7mm on an A4 page — a fine-liner, matching the pen a teacher actually marks
 * a part with. Fingerings and bowings are written in the gaps between systems, so a stroke
 * heavy enough to be comfortable to draw at phone size would obscure the notes it annotates
 * when the page is opened full size.
 */
export const PEN_WIDTH_FRACTION = 0.0025;

/**
 * Width of a NEW highlighter stroke, as a fraction of the page height.
 *
 * 0.018 is a shade over one staff height on a typical page, so a single pass covers a
 * staff — the gesture users expect ("highlight this passage") rather than one that needs
 * three careful strokes to cover the music.
 */
export const HIGHLIGHTER_WIDTH_FRACTION = 0.018;

/** Base width of a FOUNTAIN stroke, as a fraction of page height. Broader than the ballpoint
 *  (`PEN_WIDTH_FRACTION`) because a nib lays a wider line, and pressure scales it up and down from
 *  here (see `fountain.pressureToWidth`). */
export const FOUNTAIN_WIDTH_FRACTION = 0.006;

/** Default TAPE width, as a fraction of page height — a broad strip that covers a line of text or a
 *  bowing. Wider than the highlighter because tape's job is to hide, not to tint. */
export const TAPE_WIDTH_FRACTION = 0.028;

/** Default tape colour: an opaque cream, like correction tape — light enough to write dark ink on,
 *  opaque enough to hide what is under it. Customisable in the tape dropdown. */
export const TAPE_COLOR = "#f4ecd8";

/** Font size of a NEW text mark, as a fraction of the page height. Matched to
 *  `STAMP_HEIGHT_FRACTION` so a typed "poco rit." sits at the same visual weight as a
 *  stamped fingering beside it. */
export const TEXT_SIZE_FRACTION = STAMP_HEIGHT_FRACTION;

/** Default pen colour — the same red as stamps, so a page reads as one hand. */
export const PEN_COLOR = "#c0201a";

/** Default highlighter colour. Yellow, drawn at `HIGHLIGHTER_ALPHA`: it is the one
 *  highlight colour that stays legible over black notation after JPEG compression. */
export const HIGHLIGHTER_COLOR = "#ffd400";

/**
 * Simplification tolerance for ink drawn on a raster page, in NORMALISED page units.
 *
 * `inkGeom.INK_SIMPLIFY_TOLERANCE` is expressed in staff spaces and must NOT be reused
 * here — the two spaces differ by more than two orders of magnitude, and passing the
 * staff-space value would flatten every stroke on a scan into a straight line. 0.0004 of
 * the page is under a pixel on a phone-sized page and about half the pen's own stroke
 * width at export size, so the simplified path cannot visibly depart from what was drawn
 * while still discarding the dense sample clusters a slow finger emits.
 */
export const PIXEL_INK_SIMPLIFY_TOLERANCE = 0.0004;

/**
 * Colour for stamps and text.
 *
 * A single colour, deliberately, and a red one: annotation on printed music is red or
 * pencil by convention, and red is what survives being photographed. `MarkBase.layer`
 * already distinguishes student from teacher, and `types.ts` is explicit that nothing
 * renders differently on it YET — so this is one constant now rather than a colour scheme
 * invented before there is a second author to justify it.
 */
export const MARK_INK_COLOR = "#c0201a";

/**
 * Font stack for stamps and text marks.
 *
 * A serif family, because every glyph in the palette is a notation convention that is set
 * in serif on real sheet music — roman numeral positions, `sul G`, fingering digits. It
 * also keeps digits distinguishable (a sans-serif "1" next to an "I" is a genuine
 * misreading risk in exactly this palette). No custom font is loaded: an export must not
 * depend on a webfont having finished downloading.
 */
export const MARK_FONT_FAMILY = "Georgia, 'Times New Roman', serif";

/**
 * Opacity a highlighter stroke is drawn at.
 *
 * A highlighter that is not translucent is a redaction — it hides the notes underneath,
 * which is the opposite of what highlighting a passage is for. 0.35 leaves the staff fully
 * readable through it while still reading as a colour wash at arm's length on a stand.
 */
export const HIGHLIGHTER_ALPHA = 0.35;

// --- page geometry -----------------------------------------------------------

/** A page's size in device pixels. */
export interface PageBox {
  width: number;
  height: number;
}

/**
 * A crop, as fractions 0..1 of the page it applies to — `x`/`y` the top-left corner, `w`/`h`
 * the kept extent. Fractions rather than pixels for the same reason pixel anchors are: the
 * same rectangle then means the same thing at thumbnail, screen and export resolution.
 */
export interface PageCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * One page of a composed document: a SOURCE page of the original (1-BASED, as pdf.js numbers
 * them), optionally cropped. A list of these is the whole plan for an output file — its order
 * is the output order, a source page may appear twice (a duplicate) or not at all (deleted).
 * This is the organizer's currency, and `exportAnnotatedPdf` consumes it directly.
 */
export interface ExportPlanPage {
  src: number;
  crop?: PageCrop;
  /**
   * Whether THIS page gets its marks. Defaults to true; `false` writes the page clean even
   * when the export as a whole is including annotations.
   *
   * It exists for the duplicate. "Duplicate this page" means one of two different things —
   * a second copy of the page as it stands, markings and all, or a fresh clean copy of the
   * same music to try a different fingering on — and only the player knows which. The
   * choice has to live on the PAGE rather than on the export, because the two copies sit in
   * the same file: one carries the ink, the other does not. Every consumer of a plan honours
   * it, so the organizer's tile, the exported PDF and a saved copy's marks all agree.
   */
  marks?: boolean;
}

/**
 * Whether a crop keeps the whole page (to within a thousandth — a handle nudged and put back
 * is not a crop). Such a crop is dropped from a plan so the page is emitted exactly as it is.
 */
export function isFullPage(c: PageCrop | undefined): boolean {
  return !c || (c.x < 0.001 && c.y < 0.001 && c.w > 0.999 && c.h > 0.999);
}

/**
 * The crop as a device-pixel rectangle of a rendered page, at least 1×1 and clamped to the
 * surface — a rounding that ran a pixel past the edge would otherwise ask for pixels the
 * page does not have.
 */
export function cropPx(
  box: PageBox,
  c: PageCrop,
): { x: number; y: number; width: number; height: number } {
  const x = Math.min(box.width - 1, Math.max(0, Math.round(c.x * box.width)));
  const y = Math.min(box.height - 1, Math.max(0, Math.round(c.y * box.height)));
  const width = Math.max(1, Math.min(box.width - x, Math.round(c.w * box.width)));
  const height = Math.max(1, Math.min(box.height - y, Math.round(c.h * box.height)));
  return { x, y, width, height };
}

/**
 * The pixel size a page of the given intrinsic size (PDF points) is exported at.
 *
 * Scales UP as well as down, unlike the scan pipeline's cap. That is the point: a page's
 * intrinsic size in points is a coordinate space, not a resolution, so a Letter page whose
 * MediaBox is 792pt tall must be re-rendered at 2200px to be worth reading — echoing the
 * point count would produce a ~100dpi export of a page the reader was showing at 260.
 *
 * Both axes always scale by the SAME factor, and the area cap is applied by scaling that
 * one factor rather than clamping each axis. Clamping independently is the easy mistake
 * and it silently squashes the page — staff spacing goes wrong, and because the image is
 * then stretched to fill its MediaBox nothing downstream can tell it happened.
 *
 * A degenerate size returns a 1x1 page rather than throwing: the caller is mid-export over
 * a document the user is waiting on, and one bad page is worth far less than the export.
 */
export function exportPageSize(
  intrinsicW: number,
  intrinsicH: number,
  longEdgePx: number = EXPORT_LONG_EDGE_PX,
  maxPx: number = EXPORT_MAX_PAGE_PX,
): PageBox {
  if (!(intrinsicW > 0) || !(intrinsicH > 0) || !Number.isFinite(intrinsicW) || !Number.isFinite(intrinsicH)) {
    return { width: 1, height: 1 };
  }
  const edge = Number.isFinite(longEdgePx) && longEdgePx > 0 ? longEdgePx : EXPORT_LONG_EDGE_PX;
  let scale = edge / Math.max(intrinsicW, intrinsicH);

  const cap = Number.isFinite(maxPx) && maxPx > 0 ? maxPx : EXPORT_MAX_PAGE_PX;
  const px = intrinsicW * scale * (intrinsicH * scale);
  if (px > cap) scale *= Math.sqrt(cap / px);

  return {
    width: Math.max(1, Math.round(intrinsicW * scale)),
    height: Math.max(1, Math.round(intrinsicH * scale)),
  };
}

/** The page's aspect (width / height) — the factor that makes the normalised space
 *  isotropic for hit testing. 1 for a degenerate box, so callers never divide by zero. */
export function pageAspect(box: PageBox): number {
  return box.height > 0 && box.width > 0 ? box.width / box.height : 1;
}

/** Absolute pixel position of a pixel-anchored mark. Returns null for any other anchor
 *  kind, so a mixed document (engraved marks + scan marks) cannot leak a note anchor onto
 *  a raster page at coordinates that would mean nothing. */
export function markPointPx(mark: Mark, box: PageBox): MarkPt | null {
  const a = mark.anchor;
  if (a.kind !== "pixel") return null;
  if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) return null;
  return { x: a.x * box.width, y: a.y * box.height };
}

/**
 * An ink stroke's points in absolute device pixels.
 *
 * `InkMark.points` are stored RELATIVE to the anchor origin (see `types.ts`), so the
 * anchor is added back before scaling. Each axis is scaled by its own edge, which is the
 * exact inverse of how `pointToAnchor` normalised them — so the stroke reproduces the
 * drawn shape exactly at any page size, including a non-square one.
 */
export function inkPointsPx(mark: InkMark | TapeMark, box: PageBox): MarkPt[] {
  return inkStrokePx(mark, box).points;
}

/**
 * An ink stroke's points in device pixels WITH its pressures, kept in lockstep.
 *
 * A fountain stroke's `pressures` are read positionally against its points, so when a
 * point is dropped for not being a finite number its pressure has to go with it — otherwise
 * every point after the gap takes the pressure that belonged to its neighbour and the
 * exported stroke thickens and thins in the wrong places. Pressures are only ever consumed
 * through here, never read off the mark beside a separately-filtered point list.
 */
export function inkStrokePx(
  mark: InkMark | TapeMark,
  box: PageBox,
): { points: MarkPt[]; pressures: number[] | undefined } {
  const origin = markPointPx(mark, box);
  if (!origin) return { points: [], pressures: undefined };
  const stored = "pressures" in mark ? mark.pressures : undefined;
  const points: MarkPt[] = [];
  const pressures: number[] | undefined = stored ? [] : undefined;
  mark.points.forEach((p, i) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    points.push({ x: origin.x + p.x * box.width, y: origin.y + p.y * box.height });
    // A pressure the stroke never recorded reads as mid (see `fountain.prepare`).
    if (pressures && stored) pressures.push(stored[i] ?? 0.5);
  });
  return { points, pressures };
}

/** A page-height fraction in device pixels. The one place scalars are converted, so the
 *  convention in `SCALARS_ARE_PAGE_HEIGHT_FRACTIONS` has exactly one implementation. */
export function scalarPx(fraction: number, box: PageBox): number {
  return Number.isFinite(fraction) && fraction > 0 ? fraction * box.height : 0;
}

/** Drawn width of an ink stroke, in device pixels. Floored at one pixel: a stroke thinner
 *  than a pixel is still ink the user drew, and rounding it to nothing makes marks
 *  disappear from an export at small page sizes. */
export function inkWidthPx(mark: InkMark | TapeMark, box: PageBox): number {
  return Math.max(1, scalarPx(mark.width, box));
}

/** Font size of a text mark, in device pixels. */
export function textSizePx(mark: TextMark, box: PageBox): number {
  return Math.max(1, scalarPx(mark.size, box));
}

/** Height of a stamp, in device pixels. */
export function stampSizePx(box: PageBox): number {
  return Math.max(1, scalarPx(STAMP_HEIGHT_FRACTION, box));
}

// --- stamp artwork -----------------------------------------------------------

/**
 * How one stamp is drawn: either a short piece of text, or a polyline in a unit box.
 *
 * The polyline case exists for the bow signs specifically, and it is not fussiness. The
 * Unicode musical down-bow and up-bow (U+1D1AA/U+1D1AB) live in a plane that most system
 * fonts — including the iOS defaults this ships on — do not cover, so drawing them as text
 * yields a tofu box. Bow direction is the single most important mark this palette exists
 * for; it cannot be allowed to depend on font coverage. As a polyline it renders
 * identically in SVG (`<polyline>`) and canvas (moveTo/lineTo), with no path parser on
 * either side.
 *
 * Unit box is -0.5..0.5 on both axes with y DOWN, matching both SVG and canvas, so a
 * caller draws it by scaling to `stampSizePx` and translating to the anchor point.
 */
/** A circle in the stamp's unit box: centre + radius, all in the -0.5..0.5 space. */
export interface StampDisc {
  x: number;
  y: number;
  r: number;
}

export type StampArt =
  /** A short abbreviation set in the mark font (dynamics, Italian terms). ASCII only —
   *  `exportPdf.test` pins that, because a Unicode musical glyph tofus in a UI font. */
  | { kind: "text"; text: string }
  /** A single open polyline — the two bow signs, kept as their own kind for the test that
   *  guards "bow direction is drawn as geometry, never as a font glyph". */
  | { kind: "poly"; points: MarkPt[] }
  /**
   * A composite line drawing — the general primitive behind the articulation, ornament and
   * navigation glyphs, drawn identically in SVG (`stampVectorNodes`) and on canvas
   * (`drawStamp`) so a fermata reads the same on the palette button, the marked page and the
   * exported PDF. Every field is optional and painted in this order (strokes, fills, discs,
   * rings), so a glyph declares only the parts it uses:
   *   strokes — open polylines, stroked (accent, tenuto, mordent, caesura…);
   *   fills   — closed polygons, filled (the staccatissimo wedge);
   *   discs   — filled circles (the staccato dot, the fermata's eye, segno's dots);
   *   rings   — stroked circles (a natural harmonic, the coda circle).
   * Coordinates share the bow signs' unit box: -0.5..0.5 on both axes, y DOWN.
   */
  | {
      kind: "vector";
      strokes?: MarkPt[][];
      fills?: MarkPt[][];
      discs?: StampDisc[];
      rings?: StampDisc[];
    };

/**
 * The drawn form of every symbol in the palette.
 *
 * These are NOTATION CONVENTIONS, not UI labels, and each one is the abbreviation a violin
 * teacher actually writes on a part — which is why they are collected here for Ken to
 * argue with rather than being spelled inline at a draw call:
 *   - fingerings are bare digits, as engraved;
 *   - positions are ROMAN numerals, which is how position is marked in every method book,
 *     and is also what keeps "3rd position" from being confused with "3rd finger";
 *   - bow placement uses the standard Italian-derived abbreviations (pt = punta, fr =
 *     frog/tallone, WB/UH/LH = whole/upper-half/lower-half bow);
 *   - string indications are written out as `sul G` rather than reduced to a numeral,
 *     because numerals are already spent on position above.
 *
 * THE SECOND BLOCK — dynamics, articulations, ornaments, expression and navigation — is the
 * general music vocabulary a player expects from forScore/Newzik, added because the violin
 * set alone was too thin to mark a real part. Dynamics and Italian terms are `text` (they
 * ARE letters); the articulation/ornament/navigation glyphs that are NOT letters are drawn as
 * `vector` line art, for the same reason the bow signs are — their Unicode forms tofu in a UI
 * font, and a hand-drawn form reads correctly at button size and burns into the PDF cleanly.
 * The unit box is -0.5..0.5 on both axes with y DOWN, so a caller scales by the stamp size.
 */
export const STAMP_ART: Record<StampSymbol, StampArt> = {
  finger0: { kind: "text", text: "0" },
  finger1: { kind: "text", text: "1" },
  finger2: { kind: "text", text: "2" },
  finger3: { kind: "text", text: "3" },
  finger4: { kind: "text", text: "4" },

  pos1: { kind: "text", text: "I" },
  pos2: { kind: "text", text: "II" },
  pos3: { kind: "text", text: "III" },
  pos4: { kind: "text", text: "IV" },
  pos5: { kind: "text", text: "V" },
  pos6: { kind: "text", text: "VI" },
  pos7: { kind: "text", text: "VII" },

  // The down-bow bracket: two descenders off a flat top, open at the bottom.
  bowDown: {
    kind: "poly",
    points: [
      { x: -0.42, y: 0.34 },
      { x: -0.42, y: -0.3 },
      { x: 0.42, y: -0.3 },
      { x: 0.42, y: 0.34 },
    ],
  },
  // The up-bow wedge: a open V, apex down.
  bowUp: {
    kind: "poly",
    points: [
      { x: -0.42, y: -0.32 },
      { x: 0, y: 0.34 },
      { x: 0.42, y: -0.32 },
    ],
  },

  bowTip: { kind: "text", text: "pt" },
  bowFrog: { kind: "text", text: "fr" },
  bowWhole: { kind: "text", text: "WB" },
  bowUpper: { kind: "text", text: "UH" },
  bowLower: { kind: "text", text: "LH" },

  sulG: { kind: "text", text: "sul G" },
  sulD: { kind: "text", text: "sul D" },
  sulA: { kind: "text", text: "sul A" },
  sulE: { kind: "text", text: "sul E" },

  // --- Dynamics: levels, then the sudden/accented ones. All literally letters. ---
  dynPPP: { kind: "text", text: "ppp" },
  dynPP: { kind: "text", text: "pp" },
  dynP: { kind: "text", text: "p" },
  dynMP: { kind: "text", text: "mp" },
  dynMF: { kind: "text", text: "mf" },
  dynF: { kind: "text", text: "f" },
  dynFF: { kind: "text", text: "ff" },
  dynFFF: { kind: "text", text: "fff" },
  dynFP: { kind: "text", text: "fp" },
  dynSF: { kind: "text", text: "sf" },
  dynSFZ: { kind: "text", text: "sfz" },
  dynFZ: { kind: "text", text: "fz" },

  // --- Articulation. Non-letter marks, so line art. ---
  // Staccato: a single dot on the note.
  artStaccato: { kind: "vector", discs: [{ x: 0, y: 0, r: 0.13 }] },
  // Staccatissimo: a narrow filled wedge, apex down.
  artStaccatiss: {
    kind: "vector",
    fills: [[{ x: -0.11, y: -0.26 }, { x: 0.11, y: -0.26 }, { x: 0, y: 0.28 }]],
  },
  // Accent: an open ">", apex to the right.
  artAccent: { kind: "vector", strokes: [[{ x: -0.34, y: -0.3 }, { x: 0.34, y: 0 }, { x: -0.34, y: 0.3 }]] },
  // Marcato: the "roof", apex up, open at the bottom.
  artMarcato: { kind: "vector", strokes: [[{ x: -0.3, y: 0.26 }, { x: 0, y: -0.3 }, { x: 0.3, y: 0.26 }]] },
  // Tenuto: a short, deliberate horizontal bar.
  artTenuto: { kind: "vector", strokes: [[{ x: -0.34, y: 0 }, { x: 0.34, y: 0 }]] },
  // Fermata: a dome (upper semicircle sampled as a polyline) over its eye.
  artFermata: {
    kind: "vector",
    strokes: [
      [
        { x: -0.36, y: 0.12 },
        { x: -0.333, y: -0.018 },
        { x: -0.255, y: -0.135 },
        { x: -0.138, y: -0.213 },
        { x: 0, y: -0.24 },
        { x: 0.138, y: -0.213 },
        { x: 0.255, y: -0.135 },
        { x: 0.333, y: -0.018 },
        { x: 0.36, y: 0.12 },
      ],
    ],
    discs: [{ x: 0, y: 0, r: 0.07 }],
  },

  // --- Ornaments. "tr" is a letter pair; the rest are drawn. ---
  ornTrill: { kind: "text", text: "tr" },
  // Mordent: a two-tooth zigzag, teeth pointing up.
  ornMordent: {
    kind: "vector",
    strokes: [
      [
        { x: -0.4, y: 0.05 },
        { x: -0.2, y: -0.17 },
        { x: 0, y: 0.05 },
        { x: 0.2, y: -0.17 },
        { x: 0.4, y: 0.05 },
      ],
    ],
  },
  // Lower mordent: the same zigzag with a vertical stroke through it.
  ornMordentLow: {
    kind: "vector",
    strokes: [
      [
        { x: -0.4, y: 0.05 },
        { x: -0.2, y: -0.17 },
        { x: 0, y: 0.05 },
        { x: 0.2, y: -0.17 },
        { x: 0.4, y: 0.05 },
      ],
      [{ x: 0, y: -0.32 }, { x: 0, y: 0.26 }],
    ],
  },
  // Turn (gruppetto): a horizontal S.
  ornTurn: {
    kind: "vector",
    strokes: [
      [
        { x: -0.42, y: 0.06 },
        { x: -0.34, y: -0.08 },
        { x: -0.2, y: -0.16 },
        { x: -0.06, y: -0.1 },
        { x: 0, y: 0 },
        { x: 0.06, y: 0.1 },
        { x: 0.2, y: 0.16 },
        { x: 0.34, y: 0.08 },
        { x: 0.42, y: -0.06 },
      ],
    ],
  },

  // --- Technique. ---
  techPizz: { kind: "text", text: "pizz." },
  techArco: { kind: "text", text: "arco" },
  // Natural harmonic: a small open circle.
  techHarmonic: { kind: "vector", rings: [{ x: 0, y: 0, r: 0.26 }] },
  // Left-hand pizzicato: the "+".
  techLHPizz: {
    kind: "vector",
    strokes: [
      [{ x: -0.3, y: 0 }, { x: 0.3, y: 0 }],
      [{ x: 0, y: -0.3 }, { x: 0, y: 0.3 }],
    ],
  },

  // --- Expression: tempo, shape and character, all Italian terms. ---
  exprRit: { kind: "text", text: "rit." },
  exprRall: { kind: "text", text: "rall." },
  exprAccel: { kind: "text", text: "accel." },
  exprATempo: { kind: "text", text: "a tempo" },
  exprRubato: { kind: "text", text: "rubato" },
  exprCresc: { kind: "text", text: "cresc." },
  exprDim: { kind: "text", text: "dim." },
  exprPoco: { kind: "text", text: "poco" },
  exprMolto: { kind: "text", text: "molto" },
  exprDolce: { kind: "text", text: "dolce" },
  exprEspr: { kind: "text", text: "espr." },
  exprLegato: { kind: "text", text: "legato" },
  exprSim: { kind: "text", text: "sim." },
  exprSempre: { kind: "text", text: "sempre" },
  exprSub: { kind: "text", text: "sub." },

  // --- Navigation. The segno and coda are drawn; the rest are the printed words. ---
  // Segno: an S-body with a slash and two dots in opposite corners.
  navSegno: {
    kind: "vector",
    strokes: [
      [
        { x: 0.12, y: -0.3 },
        { x: -0.04, y: -0.34 },
        { x: -0.14, y: -0.22 },
        { x: -0.02, y: -0.08 },
        { x: 0.1, y: 0.06 },
        { x: 0.14, y: 0.2 },
        { x: 0.02, y: 0.32 },
        { x: -0.14, y: 0.3 },
      ],
      [{ x: -0.28, y: 0.3 }, { x: 0.28, y: -0.3 }],
    ],
    discs: [
      { x: 0.24, y: -0.18, r: 0.05 },
      { x: -0.24, y: 0.18, r: 0.05 },
    ],
  },
  // Coda: a circle with a full-height cross through it.
  navCoda: {
    kind: "vector",
    rings: [{ x: 0, y: 0, r: 0.24 }],
    strokes: [
      [{ x: 0, y: -0.42 }, { x: 0, y: 0.42 }],
      [{ x: -0.42, y: 0 }, { x: 0.42, y: 0 }],
    ],
  },
  navToCoda: { kind: "text", text: "To Coda" },
  navDC: { kind: "text", text: "D.C." },
  navDS: { kind: "text", text: "D.S." },
  navFine: { kind: "text", text: "Fine" },
  navOttavaUp: { kind: "text", text: "8va" },
  navOttavaDown: { kind: "text", text: "8vb" },
  // Breath mark: a comma near the top of the staff.
  navBreath: {
    kind: "vector",
    strokes: [
      [
        { x: 0.1, y: -0.26 },
        { x: 0.14, y: -0.14 },
        { x: 0.08, y: -0.02 },
        { x: -0.04, y: 0.1 },
        { x: -0.14, y: 0.2 },
      ],
    ],
  },
  // Caesura: two parallel slashes — the "railroad tracks".
  navCaesura: {
    kind: "vector",
    strokes: [
      [{ x: -0.16, y: 0.28 }, { x: 0.04, y: -0.28 }],
      [{ x: 0.06, y: 0.28 }, { x: 0.26, y: -0.28 }],
    ],
  },
  navGP: { kind: "text", text: "G.P." },
};

/**
 * Stroke width for a polyline stamp, as a fraction of the stamp's own height.
 *
 * Tied to the stamp rather than to the page so a bow sign keeps its proportions if
 * `STAMP_HEIGHT_FRACTION` is retuned. 0.14 matches the visual weight of the text stamps
 * beside it at the same size.
 */
export const STAMP_STROKE_FRACTION = 0.14;

// --- hit testing (the eraser) ------------------------------------------------

/**
 * Eraser reach, as a fraction of the page height.
 *
 * 0.012 is about 8px on a phone-sized page and ~26px on an exported one — under the 44pt
 * touch target on purpose, for the same reason `NOTE_ATTACH_STAFF_SPACES` is: a generous
 * eraser is not a friendlier eraser, it is one that deletes the fingering next to the one
 * you meant. Object-level erase makes an over-reach expensive (a whole stroke, not a
 * crumb), so this errs small and lets the user tap again.
 */
export const ERASE_RADIUS_FRACTION = 0.012;

/**
 * Is `p` (NORMALISED page coordinates) close enough to `mark` to erase it?
 *
 * Works in an ISOTROPIC space: x is multiplied by the page aspect so that one unit
 * horizontally and one unit vertically are the same physical distance. Without that step
 * the eraser on a portrait page reaches ~29% further sideways than up-down, which reads as
 * "it erased the wrong one" rather than as a bug. `radius` is therefore in page-HEIGHT
 * fractions, consistent with every other scalar here.
 *
 * Ink defers to `inkGeom.hitTest`, which measures to SEGMENTS (not vertices) and counts
 * the stroke's drawn width — the reason a long straight slur can be erased from its
 * middle. Stamps and text are hit as a box, because their drawn extent is their glyph, not
 * a spine: text is measured along its baseline from the anchor, since that is where
 * `drawMarksOnPage` puts it.
 */
export function hitMarkPixel(mark: Mark, p: MarkPt, radius: number, aspect: number): boolean {
  const a = mark.anchor;
  if (a.kind !== "pixel") return false;
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  const k = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const r = Number.isFinite(radius) && radius > 0 ? radius : 0;
  const q = { x: p.x * k, y: p.y };

  if (mark.kind === "ink" || mark.kind === "tape") {
    // Scale the stroke into the same isotropic space. `width` is already a page-height
    // fraction, so it needs no conversion — which is precisely why widths were defined
    // against height in the first place. Tape hit-tests exactly like ink (a stroke with a
    // width) — erasing it removes the whole strip, the same object-level erase as everything.
    const scaled: InkMark = {
      ...(mark as InkMark),
      points: mark.points.map((pt) => ({ x: (a.x + pt.x) * k, y: a.y + pt.y })),
    };
    return inkHitTest(scaled, q, r);
  }

  const origin = { x: a.x * k, y: a.y };
  if (mark.kind === "stamp") {
    const half = STAMP_HEIGHT_FRACTION / 2;
    return Math.abs(q.x - origin.x) <= half + r && Math.abs(q.y - origin.y) <= half + r;
  }

  // Text: drawn from the anchor rightwards, centred vertically on it. The width is
  // approximated from the character count rather than measured — `measureText` needs a
  // canvas, and this must run on the pointer path and in node. TEXT_WIDTH_PER_CHAR is a
  // deliberate over-estimate so the eraser never falls short of visible glyphs.
  const size = mark.size;
  const w = Math.max(size, mark.text.length * size * TEXT_WIDTH_PER_CHAR);
  return (
    q.x >= origin.x - r &&
    q.x <= origin.x + w + r &&
    Math.abs(q.y - origin.y) <= size / 2 + r
  );
}

/**
 * Assumed advance width of one character, as a fraction of the font size.
 *
 * Used only to give text marks an erasable footprint without a canvas to measure with.
 * 0.6 is a touch wider than a typical serif average (~0.5) on purpose: an eraser box
 * slightly larger than the glyphs erases text the user is clearly pointing at, whereas one
 * slightly smaller leaves a word that refuses to delete when tapped near its end.
 */
export const TEXT_WIDTH_PER_CHAR = 0.6;

// --- drawing -----------------------------------------------------------------

/**
 * The slice of `CanvasRenderingContext2D` this module draws with.
 *
 * Narrowed to an interface so the drawing logic is testable in node against a recording
 * fake — the whole reason mark placement can be pinned by a test at all, given there is no
 * jsdom here. A real `CanvasRenderingContext2D` satisfies it structurally, so callers pass
 * one directly with no adapter.
 */
export interface ExportCtx {
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  stroke(): void;
  fill(): void;
  fillText(text: string, x: number, y: number): void;
  globalAlpha: number;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
}

/** CSS `font` shorthand for a mark at the given pixel size. Shared by the canvas
 *  flattener and the SVG overlay so the two cannot render different type. */
export const markFont = (px: number): string => `${px}px ${MARK_FONT_FAMILY}`;

/**
 * Paint marks onto an already-rendered page.
 *
 * Marks are drawn in ARRAY ORDER, which `markDoc` guarantees is chronological — later
 * marks paint over earlier ones, matching both the screen and the intuition that the last
 * thing you wrote is on top.
 *
 * Every mark is wrapped in save/restore. That is not defensive tidiness: the highlighter
 * sets `globalAlpha`, and a leak of that onto the next mark would silently wash out every
 * subsequent stroke on the page — a bug that only appears in files that happen to contain
 * a highlighter, i.e. in the user's file and not in ours.
 *
 * Non-pixel anchors are skipped rather than approximated, per `anchors.ts`: there is no
 * honest coordinate on a scan for a mark attached to an engraved note.
 */
export function drawMarksOnPage(ctx: ExportCtx, marks: readonly Mark[], box: PageBox): void {
  // Document (chronological) order, so a mark drawn later paints over one drawn earlier — the same
  // as the screen. Tape therefore covers what was under it when it was laid, and a pen stroke made
  // afterwards exports on top of the tape.
  for (const mark of marks) {
    if (mark.anchor.kind !== "pixel") continue;
    ctx.save();
    try {
      if (mark.kind === "tape") drawTape(ctx, mark, box);
      else if (mark.kind === "ink") drawInk(ctx, mark, box);
      else if (mark.kind === "stamp") drawStamp(ctx, mark.symbol, box, markPointPx(mark, box));
      else if (mark.kind === "text") drawText(ctx, mark, box);
    } finally {
      ctx.restore();
    }
  }
}

function drawInk(ctx: ExportCtx, mark: InkMark, box: PageBox): void {
  // A fountain stroke is a FILLED variable-width polygon, not a constant-width stroke.
  if (mark.tool === "fountain" && mark.pressures) {
    // Points and pressures from the SAME pass, so a dropped point takes its pressure with it.
    const stroke = inkStrokePx(mark, box);
    const ring = fountainRing(stroke.points, stroke.pressures ?? [], inkWidthPx(mark, box));
    const head = ring[0];
    if (!head) return;
    ctx.globalAlpha = 1;
    ctx.fillStyle = mark.color;
    ctx.beginPath();
    ctx.moveTo(head.x, head.y);
    for (let i = 1; i < ring.length; i++) {
      const p = ring[i];
      if (p) ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fill();
    return;
  }

  // `smooth` resamples the stored polyline along the SAME Catmull-Rom spline that
  // `toPath` emits as Béziers for the SVG overlay. Using it here is what makes the
  // exported stroke the one the user saw rather than a faceted approximation of it —
  // canvas has no path-string parser in node, so re-using `toPath` was not an option.
  const pts = smooth(inkPointsPx(mark, box));
  const first = pts[0];
  if (!first) return;

  ctx.globalAlpha = mark.tool === "highlighter" ? HIGHLIGHTER_ALPHA : 1;
  ctx.strokeStyle = mark.color;
  ctx.lineWidth = inkWidthPx(mark, box);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  // A single-point stroke still emits a lineTo onto itself, so `lineCap: round` renders it
  // as the DOT the user tapped. Skipping it would make taps silently fail to export.
  if (pts.length === 1) ctx.lineTo(first.x, first.y);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p) ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
}

/** An opaque cover-up strip: a fat, fully-opaque stroked polyline with round ends. */
function drawTape(ctx: ExportCtx, mark: TapeMark, box: PageBox): void {
  const pts = mark.straight ? inkPointsPx(mark, box) : smooth(inkPointsPx(mark, box));
  const first = pts[0];
  if (!first) return;
  ctx.globalAlpha = 1;
  ctx.strokeStyle = mark.color;
  ctx.lineWidth = inkWidthPx(mark, box);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  if (pts.length === 1) ctx.lineTo(first.x, first.y);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p) ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
}

function drawStamp(ctx: ExportCtx, symbol: StampSymbol, box: PageBox, at: MarkPt | null): void {
  if (!at) return;
  const art = STAMP_ART[symbol];
  if (!art) return;
  const size = stampSizePx(box);

  if (art.kind === "text") {
    ctx.fillStyle = MARK_INK_COLOR;
    ctx.font = markFont(size);
    // Centred on the anchor: a stamp is a compact glyph the user drops ON a spot, unlike a
    // text mark which they expect to start where they tapped and run rightwards.
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(art.text, at.x, at.y);
    return;
  }

  const width = Math.max(1, size * STAMP_STROKE_FRACTION);
  ctx.strokeStyle = MARK_INK_COLOR;
  ctx.fillStyle = MARK_INK_COLOR;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (art.kind === "poly") {
    strokePolyPx(ctx, art.points, at, size, false);
    return;
  }

  // vector: strokes, then fills, then discs, then rings — the same order the SVG helper paints.
  for (const s of art.strokes ?? []) strokePolyPx(ctx, s, at, size, false);
  for (const f of art.fills ?? []) {
    strokePolyPx(ctx, f, at, size, true);
    ctx.fill();
  }
  // Circles are drawn as polygons because `ExportCtx` deliberately omits `arc` (it is a
  // minimal, fakeable surface); a 28-gon is round at any stamp size the reader uses.
  for (const d of art.discs ?? []) {
    strokePolyPx(ctx, discPoly(d), at, size, true);
    ctx.fill();
  }
  for (const rg of art.rings ?? []) {
    strokePolyPx(ctx, discPoly(rg), at, size, true);
    ctx.stroke();
  }
}

/** A circle in the unit box, approximated as a closed polygon (see `drawStamp`). */
function discPoly(d: StampDisc, segments = 28): MarkPt[] {
  const pts: MarkPt[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: d.x + Math.cos(a) * d.r, y: d.y + Math.sin(a) * d.r });
  }
  return pts;
}

/** Move/line a unit-box polyline into a path at the anchor, scaled by the stamp size. `close`
 *  begins the path so the caller can `fill()` (a polygon) or `stroke()` (a ring); an open
 *  stroke is emitted directly here. */
function strokePolyPx(ctx: ExportCtx, pts: MarkPt[], at: MarkPt, size: number, close: boolean): void {
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = at.x + p.x * size;
    const y = at.y + p.y * size;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  if (close) ctx.closePath();
  else ctx.stroke();
}

function drawText(ctx: ExportCtx, mark: TextMark, box: PageBox): void {
  const at = markPointPx(mark, box);
  if (!at || !mark.text) return;
  ctx.fillStyle = MARK_INK_COLOR;
  ctx.font = markFont(textSizePx(mark, box));
  // Left/middle, matching `hitMarkPixel`'s text box and the SVG overlay's
  // text-anchor="start" / dominant-baseline="central". All three must agree.
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(mark.text, at.x, at.y);
}

// --- the export --------------------------------------------------------------

/** The drawing surface an `ExportPageSource` hands back. `HTMLCanvasElement` and
 *  `OffscreenCanvas` both satisfy it, and a test can fake it in a dozen lines. */
export interface ExportCanvas {
  width: number;
  height: number;
  getContext(contextId: "2d"): ExportCtx | null;
}

/**
 * Everything `exportAnnotatedPdf` needs from the outside world.
 *
 * INJECTED, following `scan/pipeline.ts`: rasterising a PDF page needs pdf.js and encoding
 * a JPEG needs a canvas, and neither exists in node. Taking them as parameters is what
 * lets the page geometry, the mark placement, the resolution cap and the multi-page
 * ordering — every part that can be quietly wrong — be pinned by a test, leaving the
 * caller holding only the two operations that genuinely require a browser.
 */
export interface ExportPageSource {
  /** How many pages the document has. */
  pageCount: number;
  /** Intrinsic size of page `n` (1-BASED, as pdf.js numbers them), in PDF points. */
  pageSize(n: number): Promise<PageBox>;
  /** Draw page `n` into a fresh surface of exactly `px` device pixels. */
  renderPage(n: number, px: PageBox): Promise<ExportCanvas>;
  /** Encode a drawn surface as JPEG bytes. */
  encodeJpeg(canvas: ExportCanvas, quality: number): Promise<Uint8Array>;
  /**
   * Cut `rect` (device pixels of `canvas`) out into a fresh surface. Only asked for when a
   * plan page carries a crop, and a source without it makes such a plan THROW rather than
   * quietly emitting the uncropped page — a page cropped to hide a stray system, delivered
   * whole, is the wrong file. Called AFTER the marks are drawn, so the ink is cut with the page.
   */
  cropPage?(
    canvas: ExportCanvas,
    rect: { x: number; y: number; width: number; height: number },
  ): Promise<ExportCanvas>;
}

export interface ExportOptions {
  /** Override the export resolution. Defaults to `EXPORT_LONG_EDGE_PX`. */
  longEdgePx?: number;
  /** JPEG quality. Defaults to `EXPORT_JPEG_QUALITY`. */
  quality?: number;
  /** Called after each page is encoded, for a progress indicator on a slow document. */
  onProgress?: (done: number, total: number) => void;
  /**
   * Which SOURCE pages to export, 1-BASED, in output order. Omitted means every page.
   *
   * This is the page picker's channel. The job this export exists for — "email my teacher
   * the bowings" — is usually about two pages of a forty-page part, and exporting all forty
   * is both a long rasterise on a phone and a file too big to send. A subset is a SELECTION,
   * not an edit: marks stay keyed to the page they were drawn on (`marksOnPage` reads the
   * SOURCE page number), so leaving a page out never shifts another page's ink.
   */
  pages?: number[];
  /**
   * The full page plan — order, repeats, omissions AND crops — from the organizer. Takes
   * precedence over `pages`, which is the same thing without crops. Marks are drawn on the
   * SOURCE page before it is cut, so a duplicate carries its page's ink twice and a crop
   * clips the ink exactly where it clips the page.
   */
  plan?: ExportPlanPage[];
  /**
   * Whether to burn the marks into the pages. Defaults to TRUE — this is the "marked PDF"
   * export, and the default has to be the thing it is named for.
   *
   * `false` writes the same pages CLEAN: the scan as it came in, at the same resolution,
   * in the same order, with none of the pen, highlighter, stamps or text. That is the other
   * file a student needs — the part to hand to a stand partner, or to a teacher who wants to
   * mark it up themselves — and until this switch existed the only way to get it was to
   * erase everything, export, and undo. The marks themselves are never touched: this is an
   * output choice, not an edit of the document.
   */
  marks?: boolean;
}

/**
 * Resolve `ExportOptions.pages` into the concrete 1-based list of pages to write.
 *
 * AN OUT-OF-RANGE PAGE THROWS RATHER THAN BEING FILTERED OUT. Dropping it silently is the
 * same failure this module refuses everywhere else: the file still opens, still looks
 * plausible, and every page after the gap is renumbered — so "the fingering on page 4"
 * points at the wrong music and nobody finds out until the teacher does. A caller holding a
 * bad page number has a bug, and an error is how it gets to hear about it.
 *
 * ORDER AND REPEATS ARE THE CALLER'S. The list is used verbatim, so pages may be reordered
 * or repeated. The picker hands over an ascending set, which needs nothing special here.
 */
export function resolveExportPages(pages: number[] | undefined, total: number): number[] {
  if (!pages) return Array.from({ length: total }, (_, i) => i + 1);
  if (pages.length === 0) throw new Error("exportAnnotatedPdf: no pages selected");
  for (const n of pages) {
    if (!Number.isInteger(n) || n < 1 || n > total) {
      throw new Error(`exportAnnotatedPdf: page ${n} is outside 1..${total}`);
    }
  }
  return pages.slice();
}

/**
 * Resolve the pages to write from a `plan` (preferred) or a bare `pages` list, into one
 * validated plan: every source page in 1..total, every crop a real sub-rectangle of its page.
 *
 * The same rule as `resolveExportPages` for the same reason: a plan entry that names a page
 * the document lacks, or a crop that reaches outside it, is a caller bug, and an error is the
 * only outcome that does not renumber or misframe the pages after it. A crop that keeps the
 * whole page is normalised away (`isFullPage`), so "cropped to nothing" and "not cropped"
 * produce identical bytes.
 */
export function resolveExportPlan(
  plan: ExportPlanPage[] | undefined,
  pages: number[] | undefined,
  total: number,
): ExportPlanPage[] {
  if (!plan) return resolveExportPages(pages, total).map((src) => ({ src }));
  if (plan.length === 0) throw new Error("exportAnnotatedPdf: no pages in the plan");
  return plan.map((p) => {
    if (!Number.isInteger(p.src) || p.src < 1 || p.src > total) {
      throw new Error(`exportAnnotatedPdf: page ${p.src} is outside 1..${total}`);
    }
    // Only an explicit `false` is carried: "marks: true" is the default, and leaving it off a
    // resolved page keeps the plan comparable to the ones every other caller builds.
    const out: ExportPlanPage = p.marks === false ? { src: p.src, marks: false } : { src: p.src };
    const c = p.crop;
    if (!c || isFullPage(c)) return out;
    const finite = [c.x, c.y, c.w, c.h].every((v) => Number.isFinite(v));
    if (!finite || c.x < 0 || c.y < 0 || c.w <= 0 || c.h <= 0 || c.x + c.w > 1.000001 || c.y + c.h > 1.000001) {
      throw new Error(`exportAnnotatedPdf: page ${p.src} has a crop outside the page`);
    }
    return { ...out, crop: { x: c.x, y: c.y, w: c.w, h: c.h } };
  });
}

/**
 * Render every page — or just the ones `opts.pages` names — burn `doc`'s marks into each
 * (unless `opts.marks` is false), and return finished PDF bytes.
 *
 * PAGES ARE PROCESSED SEQUENTIALLY, never with `Promise.all`. Each in-flight page holds a
 * full-size canvas backing store (a 2200x1700 page is ~15MB of RGBA) plus whatever pdf.js
 * allocated to decode it; a phone that is asked for four at once is killed rather than
 * slowed. Concurrency would buy nothing anyway — pdf.js rasterises on the same thread.
 * It also keeps page ORDER a property of the loop rather than of promise resolution.
 *
 * A page whose 2D context cannot be obtained is still emitted, unmarked. That is the
 * lesser evil in an export: dropping it would silently renumber every page after it, so a
 * teacher's "bar 12 on page 4" would point at the wrong music, whereas an unmarked page is
 * a visible, self-explaining gap.
 *
 * Throws on a zero-page document, matching `jpegPagesToPdf`: a file no reader will open is
 * a much worse way to discover the problem than an error the caller can show.
 */
export async function exportAnnotatedPdf(
  doc: MarkDoc,
  src: ExportPageSource,
  opts: ExportOptions = {},
): Promise<Uint8Array> {
  const total = src.pageCount;
  if (!Number.isFinite(total) || total < 1) {
    throw new Error("exportAnnotatedPdf: document has no pages");
  }
  const longEdge = opts.longEdgePx ?? EXPORT_LONG_EDGE_PX;
  const quality = opts.quality ?? EXPORT_JPEG_QUALITY;
  // The pages actually being written — every page, unless the picker narrowed it. Progress is
  // reported against THIS length, not the document's: exporting four pages of forty counts
  // 1/4 … 4/4, because that is the work the user is waiting on.
  const chosen = resolveExportPlan(opts.plan, opts.pages, total);
  const withMarks = opts.marks ?? true;

  const encoded: JpegPage[] = [];
  for (let i = 0; i < chosen.length; i++) {
    const { src: n, crop, marks: pageMarks } = chosen[i] as ExportPlanPage;
    const intrinsic = await src.pageSize(n);
    const box = exportPageSize(intrinsic.width, intrinsic.height, longEdge);
    let canvas = await src.renderPage(n, box);
    // A clean export never asks for the context at all: the rendered page is the whole
    // output, and there is nothing to draw on it. The two switches AND together — the
    // export-wide one turns every page clean, a page's own turns just that one clean (the
    // clean half of a duplicated pair), and neither can put ink back that the other left out.
    const ctx = withMarks && pageMarks !== false ? canvas.getContext("2d") : null;
    if (ctx) {
      // `marksOnPage` is 0-BASED (it matches `Anchor.page`), pdf.js is 1-based. The
      // conversion happens here, once, rather than at each call site.
      drawMarksOnPage(ctx, marksOnPage(doc, n - 1), { width: canvas.width, height: canvas.height });
    }
    if (crop) {
      // The ink is already on the full page, so cutting the page cuts the ink with it: a mark
      // half outside the crop ends exactly where the new page edge is. The full-page surface
      // is released the moment the cut is taken, for the same reason the loop releases every
      // page below — on iOS it stays charged against the process until then.
      if (!src.cropPage) {
        throw new Error(`exportAnnotatedPdf: page ${n} is cropped but the source cannot crop`);
      }
      const full = canvas;
      canvas = await src.cropPage(full, cropPx({ width: full.width, height: full.height }, crop));
      full.width = 0;
      full.height = 0;
    }
    encoded.push({
      jpeg: await src.encodeJpeg(canvas, quality),
      // The CANVAS's own dimensions, not the requested box: if a renderer had to round or
      // clamp, the image object must declare what was actually drawn or the PDF's /Width
      // and the DCTDecode stream disagree and readers render garbage.
      width: canvas.width,
      height: canvas.height,
    });
    // The page is encoded and its dimensions are recorded, so this surface is finished with.
    // Release its backing store NOW rather than leaving it to the caller's GC: on iOS a
    // discarded canvas stays fully charged against the process until collected, so a 15-page
    // export accumulated fifteen export-resolution surfaces (~15MB each) and could be killed
    // partway through — losing the export AND the reader's unsaved annotations with it. Zeroing
    // both dimensions is the only way a web page can force the reclaim. Nothing reads `canvas`
    // after this point; the loop's next iteration allocates a fresh one.
    canvas.width = 0;
    canvas.height = 0;
    opts.onProgress?.(i + 1, chosen.length);
  }

  return jpegPagesToPdf(encoded);
}
