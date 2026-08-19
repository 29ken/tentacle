/**
 * The pdf.js half of the oversampled-scan fix — kept apart from `oversampled.ts` so the
 * decision (which files, at what size) stays testable without pdf.js or a canvas, and so
 * `importCapture` only pulls this in on the rare document that actually needs it.
 */
import { loadPdf, type PdfDoc } from "../pdfjs.ts";
import { jpegPagesToPdf } from "./pdfEncode.ts";
import { DOWNSAMPLE_QUALITY, resampleScan, targetPixels, type RasterPage } from "./oversampled.ts";

/**
 * Hand a canvas's backing store back NOW, rather than when the GC gets round to it.
 *
 * `PdfReader` documents why at length: on iOS a detached canvas keeps its full backing store
 * until a collection that comes far later than the jetsam killer, which counts the memory
 * immediately. It matters more here than anywhere — these are the pages that are hundreds of
 * megabytes decoded, and we walk every one of them.
 */
function discard(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/** Resample one page to a JPEG at `DOWNSAMPLE_DPI`. Null if it will not draw. */
async function renderPage(doc: PdfDoc, n: number): Promise<RasterPage | null> {
  let canvas: HTMLCanvasElement | null = null;
  try {
    const pg = await doc.getPage(n);
    try {
      // pdf.js's decoded image objects do not survive a previous render; start clean or the
      // page draws white. (Same reason `PdfReader` does this before every first render.)
      pg.cleanup();
      const unit = pg.getViewport({ scale: 1 });
      const target = targetPixels(unit.width, unit.height);
      const viewport = pg.getViewport({ scale: target.width / unit.width });
      canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      // A scan's page is transparent where the paper is. JPEG has no alpha, so without a white
      // ground underneath every one of these pages would come out on black.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pg.render({ canvas, canvasContext: ctx, viewport }).promise;
      const blob = await new Promise<Blob | null>((res) =>
        canvas?.toBlob((b) => res(b), "image/jpeg", DOWNSAMPLE_QUALITY),
      );
      if (!blob) return null;
      return {
        jpeg: new Uint8Array(await blob.arrayBuffer()),
        width: canvas.width,
        height: canvas.height,
      };
    } finally {
      // Give the decoded source image back before the next page asks for its own. This single
      // call is what keeps the walk to one heavy page at a time instead of the whole document.
      pg.cleanup();
    }
  } catch {
    return null;
  } finally {
    discard(canvas);
  }
}

/**
 * Resample an oversampled scan down to a resolution a screen can use.
 *
 * Returns null — meaning "keep the original" — for anything that does not come back cleanly.
 * A heavy score still opens; a half-converted one would be a score with pages missing.
 */
export async function resampleOversampledPdf(bytes: Uint8Array): Promise<Uint8Array | null> {
  let doc: PdfDoc | null = null;
  try {
    // `bitmaps: false` deliberately: the ImageBitmap path is the one shape of decoded image that
    // can arrive as `data: null` and throw out of pdf.js's 1-bit branch — and 1-bit is exactly
    // what every one of these bilevel scans is. See `loadPdf`.
    doc = await loadPdf(bytes, { bitmaps: false });
    const pageCount = doc.numPages;
    const live = doc;
    return await resampleScan(pageCount, (n) => renderPage(live, n), jpegPagesToPdf);
  } catch {
    return null;
  } finally {
    if (doc) void doc.loadingTask.destroy();
  }
}
