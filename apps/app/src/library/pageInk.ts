/**
 * DID THIS PAGE ACTUALLY DRAW ANYTHING?
 *
 * The reader banks every page it renders into a durable cache (`pageStore`) so the second visit
 * to a score is instant. That is only safe if the pixels being banked are the score. They are
 * not always: when pdf.js cannot get a page's images ready — a WASM decoder that did not load, a
 * worker torn down under memory pressure, an image too large to decode — it does NOT throw and
 * it does NOT reject. It logs "Dependent image isn't ready yet", paints the page background,
 * and RESOLVES the render as a success. The canvas that comes back is pure white.
 *
 * Nothing downstream could tell the difference. A white canvas encodes to a perfectly valid
 * JPEG, a valid JPEG is written to the store, the store reports the page as cached, and from
 * then on the reader prefers that copy over the PDF — on this open, and on every open after it,
 * because the store outlives the process. One bad moment turned into a page that was blank for
 * ever, with no error anywhere: the reported "the sheet music is blank forever now".
 *
 * So the pixels are asked whether they contain anything before they are allowed to become the
 * cached copy of a page. A page that drew nothing is still SHOWN — a genuinely blank leaf in a
 * scan must look blank — it is simply never banked, so the next visit renders it again rather
 * than inheriting the failure. That asymmetry is what makes this safe to be wrong about: a false
 * "blank" costs one re-render of a page that is cheap to render precisely because it is empty,
 * while a false "has ink" is the permanent bug above.
 *
 * The reading is deliberately crude. Pages are sampled at `SAMPLE_EDGE` square, which is a box
 * filter over the real page: a thin black line spread across a 30-pixel-wide sample cell comes
 * back as light grey rather than black, so the test is "is any sample cell not essentially
 * white", not "is any pixel dark". A truly blank page answers with a flat 255 everywhere.
 */

/** Edge of the square every page is sampled down to before it is judged. */
export const SAMPLE_EDGE = 128;
/**
 * Above this luminance a sample cell counts as white. Set close to white on purpose: the
 * question is whether ANY marks exist, and downsampling has already diluted whatever is there.
 */
export const INK_LUMA = 250;
/**
 * How many non-white cells a page needs to count as drawn. Two rather than one so a stray JPEG
 * artifact on an otherwise white page cannot pass as content — a page with real music on it
 * lights up hundreds.
 */
export const INK_MIN_CELLS = 2;

/**
 * The decision, over already-sampled RGBA bytes. Pure, so the threshold that decides what gets
 * cached is pinned by tests rather than only observable by rendering a real PDF.
 */
export const sampleHasInk = (
  data: Uint8ClampedArray | number[],
  { luma = INK_LUMA, minCells = INK_MIN_CELLS }: { luma?: number; minCells?: number } = {},
): boolean => {
  let cells = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    // Fully transparent is not white — it is nothing, and it encodes to black or white
    // depending on the encoder. Either way it is not ink.
    if (data[i + 3] === 0) continue;
    const l = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    if (l < luma && ++cells >= minCells) return true;
  }
  return false;
};

/**
 * One reusable scratch canvas for every measurement.
 *
 * This runs on the path that renders and restores pages, so it must not allocate a canvas per
 * page: a 128×128 surface is small, but iOS keeps every canvas backing store charged until a GC
 * that may arrive after the memory killer, and this module is used precisely when memory is
 * already the problem.
 */
let scratch: HTMLCanvasElement | null = null;
const scratchCtx = (): CanvasRenderingContext2D | null => {
  if (typeof document === "undefined") return null;
  if (!scratch) {
    scratch = document.createElement("canvas");
    scratch.width = SAMPLE_EDGE;
    scratch.height = SAMPLE_EDGE;
  }
  return scratch.getContext("2d", { willReadFrequently: true });
};

/**
 * Measure any drawable source of page pixels.
 *
 * White is painted underneath first, so a source with transparent regions is judged the way it
 * will look once it has been flattened into a JPEG — which is what the store holds.
 *
 * Errs towards TRUE: if the pixels cannot be read at all (no 2d context, a tainted canvas, a
 * source that will not draw), this must not be the thing that decides a page is blank and stops
 * it being cached. The caller's normal behaviour is the safe default.
 */
export const sourceHasInk = (src: CanvasImageSource): boolean => {
  const ctx = scratchCtx();
  if (!ctx) return true;
  try {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, SAMPLE_EDGE, SAMPLE_EDGE);
    ctx.drawImage(src, 0, 0, SAMPLE_EDGE, SAMPLE_EDGE);
    return sampleHasInk(ctx.getImageData(0, 0, SAMPLE_EDGE, SAMPLE_EDGE).data);
  } catch {
    return true;
  }
};

/** A rendered page canvas: did the render put anything on it? */
export const canvasHasInk = (canvas: HTMLCanvasElement): boolean =>
  canvas.width === 0 || canvas.height === 0 ? false : sourceHasInk(canvas);

/**
 * A page image already on disk: is it the score, or the white copy a failed render left behind?
 *
 * Decodes, so callers screen on size first (see `INK_SCREEN_MAX_BYTES`) rather than paying this
 * for every page they read back. Errs towards TRUE for the same reason as `sourceHasInk`.
 */
export const blobHasInk = async (blob: Blob): Promise<boolean> => {
  if (typeof createImageBitmap === "undefined") return true;
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    return sourceHasInk(bmp);
  } catch {
    return true;
  } finally {
    bmp?.close?.();
  }
};

/**
 * Only page files SMALLER than this are ink-checked when they are read back.
 *
 * A uniformly white JPEG is almost pure run-length: the blank pages this exists to find measured
 * ~15KB for a 2-megapixel canvas, and stay in that region however large the page is, while a
 * scanned page of music is hundreds of KB. Screening on size keeps the repair free for the pages
 * that are obviously fine — an ordinary score pays no decode at all — and spends one small
 * decode only where the answer is in doubt. Set well above the white figure so a sparse vector
 * page that happens to compress small is examined rather than trusted.
 */
export const INK_SCREEN_MAX_BYTES = 64 * 1024;

/**
 * The same question asked of RAW PIXELS, with no canvas involved.
 *
 * `sourceHasInk` needs something drawable, which means a canvas, which is exactly what the
 * scanner cannot spend when it is deciding whether a canvas just failed it. The scan pipeline
 * holds its page as a plain RGBA buffer it computed itself, so the reading can be taken
 * directly — and must be, because this is the KNOWN-GOOD side of the comparison: it says what
 * the page contains before an encoder is asked to reproduce it.
 *
 * Box-filtered onto the same `SAMPLE_EDGE` grid as the canvas path so the two answers mean the
 * same thing, but with the per-cell average taken over a bounded subsample (at most
 * `MAX_CELL_TAPS` points a cell). A full average of a 3.6-megapixel page would be an extra pass
 * over every pixel on the save path for a question that a scattering of taps answers just as
 * well: a page of music lights up hundreds of cells, a blank one lights up none.
 */
const MAX_CELL_TAPS = 4;

export const rgbaHasInk = (
  data: Uint8ClampedArray | number[],
  width: number,
  height: number,
): boolean => {
  if (!(width > 0) || !(height > 0) || data.length < width * height * 4) return true;
  const cells = new Uint8ClampedArray(SAMPLE_EDGE * SAMPLE_EDGE * 4);
  const cw = width / SAMPLE_EDGE;
  const ch = height / SAMPLE_EDGE;
  const stepX = Math.max(1, Math.floor(cw / MAX_CELL_TAPS));
  const stepY = Math.max(1, Math.floor(ch / MAX_CELL_TAPS));
  for (let gy = 0; gy < SAMPLE_EDGE; gy++) {
    const y0 = Math.floor(gy * ch);
    const y1 = Math.min(height, Math.max(y0 + 1, Math.floor((gy + 1) * ch)));
    for (let gx = 0; gx < SAMPLE_EDGE; gx++) {
      const x0 = Math.floor(gx * cw);
      const x1 = Math.min(width, Math.max(x0 + 1, Math.floor((gx + 1) * cw)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let y = y0; y < y1; y += stepY) {
        for (let x = x0; x < x1; x += stepX, n++) {
          const i = (y * width + x) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          a += data[i + 3];
        }
      }
      if (n === 0) continue;
      const o = (gy * SAMPLE_EDGE + gx) * 4;
      cells[o] = r / n;
      cells[o + 1] = g / n;
      cells[o + 2] = b / n;
      cells[o + 3] = a / n;
    }
  }
  return sampleHasInk(cells);
};
