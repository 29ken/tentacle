/**
 * Catching the scan that is far too detailed to draw, and cutting it down to size at import.
 *
 * THE CRASH THIS FIXES. A scan's cost to the reader is not its file size — it is the pixel
 * count of the images inside it, because pdf.js has to decode a page's image IN FULL before it
 * can draw any of it, and a 1-bit image is expanded to RGBA on the way (`convertBlackAndWhiteToRGBA`).
 * A 1200-dpi bitonal IMSLP scan measured on Ken's iPad is 8529 × 11269 = 96.1 MP a page, which
 * is ~384 MB of RGBA **for one page**, from a file that is only 2.6 MB on disk because CCITT
 * compresses bilevel text so well. Flipping through it put several of those in flight at once
 * and the WebContent process was killed — which iOS files no crash report for and Capacitor
 * silently reloads, so it reads as "the app crashed" with no explanation (see
 * `readerForensics.ts`). A normal 300-dpi scan, for comparison, is 9.6 MP — 38 MB a page.
 *
 * AND IT IS ALL THROWN AWAY. The reader fits a page into a canvas of at most a few megapixels
 * (2.4–2.8 MP on that same iPad). Decoding 96 MP to fill 2.8 MP is a ~34× oversample: the detail
 * costs the memory and then goes in the bin. So the fix is not to render it more carefully, it
 * is to stop carrying it — resample the pages once, at import, to a resolution a screen can
 * actually use, and keep that instead.
 *
 * ONLY THE PATHOLOGICAL CASE. Every ordinary import must come through untouched: born-digital
 * and engraved PDFs are vector and stay crisp at any zoom, and re-rastering one would be pure
 * damage. So this only fires on a document whose own images are already far past what any
 * screen will show, which no vector PDF can be — it has no images to measure.
 */

/**
 * Pixel ceiling for one page image before a scan counts as oversampled.
 *
 * A US Letter page at 600 dpi is 5100 × 6600 = 33.7 MP, which is already more than any screen
 * will use but is survivable a page at a time; at 1200 dpi it is 96 MP and it is not. The line
 * sits above the first and below the second on purpose, so the common IMSLP scan resolutions
 * (300 and 600 dpi) are left completely alone and only the genuinely extreme file is touched.
 */
export const OVERSAMPLE_LIMIT_PX = 40_000_000;

/**
 * What an oversampled scan is resampled TO.
 *
 * 300 dpi is the resolution scanning a page of music is normally done at, it is comfortably
 * more than the ~150 dpi the reader's own fitted canvas works out to on a 13-inch iPad, and it
 * leaves headroom to zoom in on a fingering without the page going soft.
 */
export const DOWNSAMPLE_DPI = 300;

/** PDF user-space units per inch — the fixed 72 every PDF point is defined against. */
const POINTS_PER_INCH = 72;

/** JPEG quality for the resampled pages. High, because the content is text and staves and
 *  ringing around a stem is exactly what a musician would notice on a stand. */
export const DOWNSAMPLE_QUALITY = 0.9;

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** Is `needle` at exactly `at` in `hay`? Byte-level, so a 40 MB scan is never turned into an
 *  80 MB string to search it. */
function matchAt(hay: Uint8Array, needle: Uint8Array, at: number): boolean {
  if (at + needle.length > hay.length) return false;
  for (let j = 0; j < needle.length; j += 1) if (hay[at + j] !== needle[j]) return false;
  return true;
}

const OBJ = ascii(" obj");
const STREAM = ascii("stream");
const IMAGE = ascii("/Image");

/**
 * How far an image's dictionary may run, from its `obj` to its `stream`.
 *
 * A real one is a few hundred bytes — a handful of names and numbers, like the ones in the
 * test file. The bound is what keeps this a single pass over the file (see `peakImagePixels`):
 * anything further from its `obj` than this is not a dictionary being measured, it is stream
 * data that happened to contain the token, and it is skipped instead of decoded.
 */
const MAX_DICT_BYTES = 4096;

/** A name token ends where a delimiter or whitespace begins — so `/Image` must not match the
 *  `/ImageB` and `/ImageC` that live in a ProcSet array and describe nothing about size. */
const nameEnds = (b: number | undefined): boolean =>
  b === undefined ||
  b <= 0x20 ||
  b === 0x2f /* / */ ||
  b === 0x5b ||
  b === 0x5d ||
  b === 0x3c ||
  b === 0x3e ||
  b === 0x28 ||
  b === 0x29;

/**
 * The largest image in a PDF, in pixels — 0 when it has none (a vector/engraved score).
 *
 * WHY A BYTE SCAN IS SOUND HERE, rather than a guess. An image is a PDF *stream* object, and
 * the format forbids a stream from living inside an object stream — so an image's dictionary,
 * unlike most of a modern PDF's objects, is never compressed away. It is always plain bytes on
 * disk, which means `/Width` and `/Height` can be read without decoding anything at all. That
 * matters: the entire point is to measure the file WITHOUT paying the decode we are trying to
 * avoid.
 *
 * Each `/Image` found is read inside its own object — from the `obj` that opens it to the
 * `stream` that ends its dictionary — so a neighbouring object's numbers can never be picked up
 * by mistake.
 *
 * ONE PASS, AND THE WORK PER TOKEN IS BOUNDED. This runs on the main thread, synchronously, on
 * every PDF that enters the app — a share-sheet import, an IMSLP download, a teacher's part —
 * and none of those are trusted bytes. An earlier version searched forward from each `/Image`
 * to the next `stream` with no limit and started over at the next `/Image`, so a file that was
 * nothing but `/Image ` tokens cost bytes² and a few hundred kilobytes of it held the thread
 * past the point where iOS kills the WebView (which Capacitor reloads silently, so it reads as
 * "the app crashed"). Now the file is walked once, tracking the most recent `obj` and whether
 * an `/Image` has been seen since it; a `stream` closes the dictionary and it is decoded only
 * if it fits `MAX_DICT_BYTES`. Nothing is ever re-scanned, so the cost is the file's length.
 */
export function peakImagePixels(bytes: Uint8Array): number {
  let peak = 0;
  /** Where the most recent ` obj` began, or -1 — the dictionary being read starts here. */
  let objAt = -1;
  /** An `/Image` subtype has been seen since `objAt`. */
  let image = false;
  const n = bytes.length;
  for (let i = 0; i < n; i += 1) {
    const b = bytes[i];
    if (b === 0x20 /* space */ && matchAt(bytes, OBJ, i)) {
      objAt = i;
      image = false;
      i += OBJ.length - 1;
    } else if (b === 0x2f /* / */ && matchAt(bytes, IMAGE, i)) {
      // /ImageB, /ImageC — a ProcSet entry, not a subtype — and an /Image too far from any
      // `obj` to be in its dictionary are both left alone.
      if (nameEnds(bytes[i + IMAGE.length]) && objAt >= 0 && i - objAt <= MAX_DICT_BYTES) image = true;
      i += IMAGE.length - 1;
    } else if (b === 0x73 /* s */ && image && matchAt(bytes, STREAM, i)) {
      if (i - objAt <= MAX_DICT_BYTES) {
        const dict = new TextDecoder("latin1").decode(bytes.subarray(objAt, i));
        const w = /\/Width\s+(\d+)/.exec(dict);
        const h = /\/Height\s+(\d+)/.exec(dict);
        if (w && h) peak = Math.max(peak, Number(w[1]) * Number(h[1]));
      }
      // The dictionary is closed either way; what follows is stream data until the next `obj`.
      objAt = -1;
      image = false;
      i += STREAM.length - 1;
    }
  }
  return peak;
}

/** Is this PDF carrying more detail than any screen can use — enough to run the reader out of
 *  memory a page at a time? */
export const isOversampled = (bytes: Uint8Array): boolean =>
  peakImagePixels(bytes) > OVERSAMPLE_LIMIT_PX;

/**
 * Ceiling on the canvas one resampled page is drawn into.
 *
 * The same limit `PdfReader` draws under: past roughly 16.7M px WKWebView refuses the
 * allocation SILENTLY — `getContext` still answers, drawing reports nothing, and the page comes
 * out blank. 300 dpi on any paper size a score is printed at lands far below this; it is here so
 * an unusually large MediaBox (a poster-sized plate) is resampled slightly softer instead of
 * being resampled to nothing.
 */
export const MAX_RESAMPLE_PX = 12_000_000;

/**
 * The pixel size one page should be resampled to, given its size in PDF points.
 *
 * Returned rather than assumed so the arithmetic — points ÷ 72 × dpi, backed off under
 * `MAX_RESAMPLE_PX` — is pinned by a test instead of being spread across the render call.
 */
export const targetPixels = (
  widthPt: number,
  heightPt: number,
  dpi: number = DOWNSAMPLE_DPI,
): { width: number; height: number } => {
  const w = Math.max(1, (widthPt / POINTS_PER_INCH) * dpi);
  const h = Math.max(1, (heightPt / POINTS_PER_INCH) * dpi);
  // Scale both edges by the same factor, so a backed-off page keeps its shape.
  const back = w * h > MAX_RESAMPLE_PX ? Math.sqrt(MAX_RESAMPLE_PX / (w * h)) : 1;
  return {
    width: Math.max(1, Math.round(w * back)),
    height: Math.max(1, Math.round(h * back)),
  };
};

/** One page, resampled. Matches `pdfEncode`'s `JpegPage` so the result can be handed straight
 *  to `jpegPagesToPdf`. */
export interface RasterPage {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

/**
 * Resample every page of a PDF to JPEG at `DOWNSAMPLE_DPI`.
 *
 * Injected rather than imported so this module stays free of pdf.js and a canvas, exactly as
 * `importCapture` keeps itself testable with `PdfMetaFn`. `rasterize` MUST work one page at a
 * time and free each page before starting the next: the whole problem is that a single page of
 * one of these files is hundreds of megabytes decoded, so two at once is the very failure being
 * fixed.
 *
 * Returns null when nothing usable came back, which the caller reads as "keep the original" —
 * a scan that is merely expensive to draw is still far better than no score at all.
 */
export async function resampleScan(
  pageCount: number,
  rasterize: (page: number) => Promise<RasterPage | null>,
  encode: (pages: RasterPage[]) => Uint8Array,
): Promise<Uint8Array | null> {
  if (!(pageCount > 0)) return null;
  const pages: RasterPage[] = [];
  for (let n = 1; n <= pageCount; n += 1) {
    const page = await rasterize(n);
    // A page that will not resample is not worth losing the document over, but it IS worth
    // refusing the swap: a scan silently missing page 7 is worse than a scan that is heavy.
    if (!page) return null;
    pages.push(page);
  }
  return pages.length ? encode(pages) : null;
}
