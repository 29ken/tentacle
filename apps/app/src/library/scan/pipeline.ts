/**
 * The DOM-free half of "Save" — turn captured pages (photo + its four corners) into
 * finished PDF bytes.
 *
 * WHY this exists as its own module rather than living in ScanCapture: everything
 * between "the user is happy with the corners" and "we have bytes to pin" is pure
 * arithmetic over pixels, and it is the part most likely to be quietly wrong (an
 * inverted aspect ratio, an unbounded output size, a page dropped from a loop). A
 * React component cannot be unit-tested in node, so keeping this here means the
 * risky part is the tested part and the component is left holding only what genuinely
 * needs a DOM: pointer drags and a canvas.
 *
 * The JPEG encoder is INJECTED for the same reason. Encoding is the one step with no
 * pure-JS implementation we're willing to write (`pdfEncode` embeds JPEG streams
 * verbatim precisely so we never have to), and it only exists on canvas. Taking it as
 * a parameter keeps the orchestration testable with a fake, and — not incidentally —
 * documents that this module makes no assumption about quality settings or colour
 * space; whatever the caller's encoder emits, `jpegPagesToPdf` sniffs and declares.
 *
 * Pages are encoded SEQUENTIALLY, not with Promise.all. Each in-flight page holds a
 * full RGBA warp buffer (a 2200x1700 page is ~15MB) plus its decoded source, and a
 * phone browser that allocates four of those at once gets killed rather than slowed.
 * Concurrency would buy nothing anyway: the warp is CPU-bound on the same thread.
 */
import type { Quad, RgbaImage } from "./geom.ts";
import { deskewedQuad, estimateSkewRad } from "./deskew.ts";
import { enhancePage, type EnhanceMode } from "./enhance.ts";
import { detectGutter, splitAt } from "./spread.ts";
import { outputSizeFor, recoverAspect } from "./perspective.ts";
import { warpToRect } from "./warp.ts";
import { jpegPagesToPdf, pdfPageBox, type JpegPage } from "./pdfEncode.ts";
import { MAX_RESAMPLE_PX } from "./oversampled.ts";

/**
 * Longest edge, in pixels, of any page we emit.
 *
 * Two costs are being bounded at once, and they pull in the same direction. The warp
 * is strictly O(outW * outH), so an uncapped page from a 48MP phone camera shot close
 * up could ask for a 6000px edge — ~30x the pixels of this cap, i.e. seconds of frozen
 * UI per page. And the JPEG lands in localStorage-adjacent device storage via
 * useImports, where a multi-page scan at that size runs to tens of megabytes.
 *
 * 2200 is chosen against the subject, not the sensor: a portrait A4/Letter page at
 * 2200px tall is ~260dpi, comfortably past the ~200dpi where sheet-music staff lines,
 * ledger lines and accidentals stop being reliably legible on a zoomed-in tablet. Going
 * higher photographs the paper's texture, not more music.
 *
 * Note this only ever scales DOWN. A page whose natural flattened size is already small
 * — a photo taken from far away, or a small quad on a modest image — is left alone;
 * upsampling would invent detail, inflate the file, and slow the warp for nothing.
 */
export const MAX_EDGE = 2200;

/**
 * Pixel budget for decoding a photo for the final warp.
 *
 * Past roughly 16.7M px WKWebView refuses a canvas SILENTLY: `getContext` still answers, but
 * `getImageData` comes back all zeros — and the warp then paints the page from those zeros.
 * Black is ink to the blank-page check, so a 24–48 MP photo out of the photo library (the
 * iPhone default, a ProRAW) saved as a solid black page while the photo itself was the only
 * real copy. The same number the reader resamples under (`oversampled.MAX_RESAMPLE_PX`), and
 * far more than the warp can use: it only ever downsamples to `MAX_EDGE`, under 5 MP, so a
 * 12 MP source still leaves it more than twice oversampled. A 4032 x 3024 camera frame sits
 * a hair over the budget and is trimmed by under one percent — invisible on the page.
 */
export const MAX_SOURCE_PX = MAX_RESAMPLE_PX;

/**
 * The size to decode a photo at for the warp: its own, unless that is past `MAX_SOURCE_PX`,
 * in which case BOTH edges back off by the same factor. The quad the user dragged is scaled
 * by the caller with these same numbers, so the page keeps its shape.
 */
export function sourceDecodeSize(
  width: number,
  height: number,
  budget: number = MAX_SOURCE_PX,
): { width: number; height: number } {
  const px = width * height;
  const back = px > budget ? Math.sqrt(budget / px) : 1;
  return {
    width: Math.max(1, Math.round(width * back)),
    height: Math.max(1, Math.round(height * back)),
  };
}

/**
 * Did the canvas actually paint? A refused allocation reads back ALL zeros — alpha
 * included, which an opaque photo never has. Sampled rather than scanned: a few hundred
 * pixels spread over the page are enough to tell a refusal from a picture.
 */
export function looksPainted(img: RgbaImage): boolean {
  const { data } = img;
  const pixels = data.length / 4;
  const step = Math.max(1, Math.floor(pixels / 512)) * 4;
  for (let i = 3; i < data.length; i += step) if (data[i] !== 0) return true;
  return false;
}

/**
 * A page image, either decoded up front or produced on demand.
 *
 * The thunk form is what lets the scanner stay memory-safe across a multi-page scan:
 * a 12MP capture is 48MB as RGBA, so holding every page decoded while the user keeps
 * shooting is a jetsam kill on a phone. The UI instead keeps each page as its compressed
 * data URL and passes a thunk that decodes it inside the loop, so peak memory is one
 * page rather than N. Callers with images already in hand (tests, any future headless
 * path) just pass the `RgbaImage`.
 */
export type PageImage = RgbaImage | (() => RgbaImage | Promise<RgbaImage>);

/** One captured page: the photo, and where the page's corners sit IN THAT PHOTO'S
 *  pixel coordinates (not normalised, not display space). */
export interface ScanPage {
  image: PageImage;
  quad: Quad;
  /** The split the finishing stage decided: fraction of the flattened width, `null` for
   *  none, `undefined` when nothing was decided (detect here). See scanSession. */
  gutterFrac?: number | null;
}

/** Compress an RGBA image to JPEG bytes. Supplied by the caller — see the module note. */
export type JpegEncoder = (img: RgbaImage) => Promise<Uint8Array>;

/**
 * What happens to a page BETWEEN the warp and the encoder.
 *
 * Both default OFF at this layer, deliberately: this module's callers include tests
 * and any future headless path whose expectations are "the warp, encoded", and a
 * processing step that silently turned itself on underneath them would be a change
 * of meaning, not a feature. The UI opts in explicitly — and it does, for both.
 */
export interface ScanProcessing {
  /** Post-warp enhancement — see enhance.ts. Default "original" (none). */
  enhance?: EnhanceMode;
  /** Level the PRINT (staff lines), not just the paper — see deskew.ts. */
  deskew?: boolean;
  /** Save a photographed open book as its TWO pages — see spread.ts. */
  splitSpreads?: boolean;
}

/**
 * Long edge of the throwaway warp the deskew estimate reads. The estimator
 * downsamples to ~560 internally anyway, so warping more pixels than this buys
 * angle precision nothing and costs a full extra resample of the page.
 */
const DESKEW_PROBE_EDGE = 560;

/**
 * Flatten ONE page: measure the residual print skew (optional), fold it into the
 * quad, warp once, enhance (optional).
 *
 * This is the single definition of "what Save does to pixels", and the capture UI's
 * flattened preview calls it too — with its own smaller output size but the SAME
 * processing options — which is what keeps the preview honest. The pattern has
 * history here: the preview once computed its own aspect and looked right while
 * Save was wrong (see ScanCapture's module comment). A preview that warped but
 * didn't deskew, or enhanced with different constants, would be that bug reborn
 * with better production values.
 *
 * ORDER: the skew is estimated on a small warp of the RAW page, not the enhanced
 * one — the estimator reads luma gradients and is shadow-immune by construction
 * (see deskew.ts), so enhancing first would cost a full-size enhance of pixels that
 * are about to be re-warped. The probe warp is cheap by budget: ~0.3MP against the
 * final warp's ~3.7MP.
 */
export function processedPage(
  image: RgbaImage,
  quad: Quad,
  width: number,
  height: number,
  processing: ScanProcessing = {},
): RgbaImage {
  return flattenScanPage(image, quad, width, height, processing).page;
}

/** A flattened page plus what the pipeline learned about it on the way. */
export interface FlattenedScan {
  page: RgbaImage;
  /** The x pixel of a detected book fold in `page`, when spread-splitting was
   *  asked for and the page confidently reads as an open book — else null. */
  gutterX: number | null;
}

/**
 * `processedPage`, keeping the by-products. The gutter is measured on the RAW
 * warp, before enhancement — ordering that matters, because half the fold's
 * evidence is its shadow and enhance.ts exists to delete shading (see
 * spread.ts). The x maps 1:1 onto the enhanced page: same geometry, same size.
 */
export function flattenScanPage(
  image: RgbaImage,
  quad: Quad,
  width: number,
  height: number,
  processing: ScanProcessing = {},
): FlattenedScan {
  let q = quad;
  if (processing.deskew) {
    const scale = Math.min(1, DESKEW_PROBE_EDGE / Math.max(width, height));
    const pw = Math.max(1, Math.round(width * scale));
    const ph = Math.max(1, Math.round(height * scale));
    const theta = estimateSkewRad(warpToRect(image, quad, pw, ph));
    // theta === 0 is the estimator saying "no confident correction" — skip the
    // quad rewrite entirely so an undecided page is bit-identical to deskew:false.
    if (theta !== 0) q = deskewedQuad(quad, theta, width, height);
  }
  const flat = warpToRect(image, q, width, height);
  const gutterX = processing.splitSpreads ? detectGutter(flat) : null;
  return { page: enhancePage(flat, processing.enhance ?? "original"), gutterX };
}

/**
 * The output size for a page: the page's TRUE proportions, at roughly the resolution the
 * photo actually supports, capped so the long edge fits MAX_EDGE.
 *
 * The two numbers come from two different places on purpose, because the quad answers two
 * questions with very different reliability:
 *
 *   - SHAPE comes from `recoverAspect`, which undoes perspective foreshortening. The
 *     quad's own edge ratio cannot answer this — a tilted portrait page measures nearly
 *     square — and using it was the bug that made angled scans come out stretched.
 *   - SCALE comes from `outputSizeFor`'s longest edge. Perspective ruins the ratio of
 *     those edges but not their magnitude: the longest edge is the best-resolved part of
 *     the page, and matching it means the corrected page is resampled at the detail the
 *     photo genuinely holds. Deriving scale from the recovered aspect instead would let
 *     an aspect error shrink the output and throw away real pixels.
 *
 * So the long edge keeps the size it had before this correction existed and the short one
 * moves to satisfy the true ratio — legibility is unchanged, only the shape is fixed.
 * Note the correction can make one axis LARGER than its measured edge; that is intended,
 * it is undoing the compression, the same reasoning that makes `outputSizeFor` take the
 * max rather than the mean.
 *
 * `imageW`/`imageH` are the SOURCE PHOTO's dimensions, needed for the principal point.
 * When the aspect cannot be recovered we keep the old max-edge behaviour, which is what
 * makes this strictly an improvement: the previously-correct frontal case is untouched.
 *
 * Both axes are then scaled by the SAME factor. Clamping each axis independently is the
 * easy mistake here and it silently squashes the page — staff spacing goes wrong, and
 * because the PDF then scales the image to fill its MediaBox, nothing downstream can tell.
 */
export function cappedOutputSize(
  quad: Quad,
  imageW: number,
  imageH: number,
): { width: number; height: number } {
  const natural = outputSizeFor(quad);
  const aspect = recoverAspect(quad, imageW, imageH);

  let width = natural.width;
  let height = natural.height;
  if (aspect !== null) {
    const longEdge = Math.max(natural.width, natural.height);
    // Pin whichever axis the TRUE shape says is longer, so the pinned edge is the one
    // carrying the most detail. Pinning by the measured edges instead would pin the
    // foreshortened axis on a page that perspective had made look landscape.
    if (aspect >= 1) {
      width = longEdge;
      height = longEdge / aspect;
    } else {
      height = longEdge;
      width = longEdge * aspect;
    }
  }

  const longEdge = Math.max(width, height);
  const scale = longEdge > MAX_EDGE ? MAX_EDGE / longEdge : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** What a scan produced: the PDF bytes, and the PIXEL size each page was flattened to. */
export interface ScanResult {
  bytes: Uint8Array;
  /** Per page, in order — the same sizes written into the PDF's image objects. */
  pageSizes: { width: number; height: number }[];
}

/**
 * Flatten every page and wrap the results in a single PDF.
 *
 * Throws on an empty list rather than returning a zero-page file: reaching here with no
 * pages means the UI let "Save" through in a state it shouldn't have, and a PDF that no
 * reader will open is a far worse way to learn that than an error.
 *
 * The page sizes come back with the bytes because the caller needs them and REPARSING the
 * PDF to recover them is a genuinely bad idea: it costs a dynamic pdf.js import on the save
 * path, which in WKWebView is a documented way to hang forever (see `pdfPageBox`). Returning
 * what we already computed also means the caller cannot disagree with us about it — the
 * alternative, recomputing `cappedOutputSize` from the same quad, silently assumes the
 * decoded image had exactly the dimensions the UI recorded, which is an assumption and not a
 * fact.
 */
export async function scanPagesToPdf(
  pages: ScanPage[],
  encodeJpeg: JpegEncoder,
  processing: ScanProcessing = {},
): Promise<ScanResult> {
  if (pages.length === 0) throw new Error("scanPagesToPdf: needs at least one page");

  const encoded: JpegPage[] = [];
  for (const page of pages) {
    // Resolve the thunk ONCE and read the dimensions off the result. `cappedOutputSize`
    // needs them for the principal point, and calling the thunk a second time to get them
    // would decode a second full-size bitmap — the exact allocation the thunk exists to
    // avoid.
    const image = typeof page.image === "function" ? await page.image() : page.image;
    const { width, height } = cappedOutputSize(page.quad, image.width, image.height);
    // A page the finishing stage decided is not re-judged here at a different scale —
    // that is how the saved PDF got a page count the preview never showed. Only a page
    // never shown the stage is detected at save time.
    const decided = page.gutterFrac !== undefined;
    const { page: flat, gutterX: detected } = flattenScanPage(
      image,
      page.quad,
      width,
      height,
      decided ? { ...processing, splitSpreads: false } : processing,
    );
    const gutterX = decided
      ? page.gutterFrac === null
        ? null
        : Math.max(1, Math.min(width - 2, Math.round((page.gutterFrac as number) * width)))
      : detected;
    if (gutterX !== null) {
      // An open book saves as the two pages it always was, left then right —
      // reading order. Sizes diverge from the pre-split `width` here on purpose;
      // pageSizes reports what was actually written.
      const { left, right } = splitAt(flat, gutterX);
      encoded.push({ jpeg: await encodeJpeg(left), width: left.width, height: left.height });
      encoded.push({ jpeg: await encodeJpeg(right), width: right.width, height: right.height });
    } else {
      encoded.push({ jpeg: await encodeJpeg(flat), width, height });
    }
  }

  return {
    bytes: jpegPagesToPdf(encoded),
    pageSizes: encoded.map((p) => ({ width: p.width, height: p.height })),
  };
}

/**
 * The `PdfMetaFn` for a PDF we just built ourselves.
 *
 * `captureBytes` asks for a page count and the first page's intrinsic size in points, and
 * its general-purpose way to get them is pdf.js. For a file that arrived from outside that
 * is the only option. For a scan it is absurd and actively dangerous: we produced these
 * pages, so their geometry is already in hand, and the act of asking costs a dynamic
 * `import()` on the save path inside an already-lazy component — the WKWebView shape this
 * project has watched hang forever. When it hangs the user sits on "Saving…" with Cancel
 * disabled and several unsaved photographs, and force-quitting destroys the session.
 *
 * So the question is answered from the encode's own output instead. This never rejects,
 * which matters: `captureBytes` turns a `pdfMeta` rejection into "That PDF couldn't be
 * opened", a message that would be both alarming and false about a scan we had just
 * successfully encoded.
 */
export function scannedPdfMeta(
  pageSizes: { width: number; height: number }[],
): () => Promise<{ pageCount: number; intrinsicW: number; intrinsicH: number }> {
  return async () => {
    const first = pageSizes[0];
    const box = first ? pdfPageBox(first.width, first.height) : { width: 0, height: 0 };
    return { pageCount: pageSizes.length, intrinsicW: box.width, intrinsicH: box.height };
  };
}
