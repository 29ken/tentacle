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
import { outputSizeFor } from "./perspective.ts";
import { warpToRect } from "./warp.ts";
import { jpegPagesToPdf, type JpegPage } from "./pdfEncode.ts";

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
}

/** Compress an RGBA image to JPEG bytes. Supplied by the caller — see the module note. */
export type JpegEncoder = (img: RgbaImage) => Promise<Uint8Array>;

/**
 * The output size for a page: its natural flattened size, scaled down if needed so the
 * long edge fits MAX_EDGE.
 *
 * Both axes are scaled by the SAME factor. Clamping each axis independently is the easy
 * mistake here and it silently squashes the page — staff spacing goes wrong, and because
 * the PDF then scales the image to fill its MediaBox, nothing downstream can tell.
 */
export function cappedOutputSize(quad: Quad): { width: number; height: number } {
  const natural = outputSizeFor(quad);
  const longEdge = Math.max(natural.width, natural.height);
  if (longEdge <= MAX_EDGE) return natural;
  const scale = MAX_EDGE / longEdge;
  return {
    width: Math.max(1, Math.round(natural.width * scale)),
    height: Math.max(1, Math.round(natural.height * scale)),
  };
}

/**
 * Flatten every page and wrap the results in a single PDF.
 *
 * Throws on an empty list rather than returning a zero-page file: reaching here with no
 * pages means the UI let "Save" through in a state it shouldn't have, and a PDF that no
 * reader will open is a far worse way to learn that than an error.
 */
export async function scanPagesToPdf(
  pages: ScanPage[],
  encodeJpeg: JpegEncoder,
): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error("scanPagesToPdf: needs at least one page");

  const encoded: JpegPage[] = [];
  for (const page of pages) {
    const image = typeof page.image === "function" ? await page.image() : page.image;
    const { width, height } = cappedOutputSize(page.quad);
    const flat = warpToRect(image, page.quad, width, height);
    encoded.push({ jpeg: await encodeJpeg(flat), width, height });
  }

  return jpegPagesToPdf(encoded);
}
