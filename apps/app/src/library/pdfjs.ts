/**
 * pdf.js wiring for the in-app PDF reader.
 *
 * The worker is bundled as a same-origin asset (Vite's `?url` emits a hashed file in
 * the app bundle) rather than loaded from a CDN — so the reader works fully offline,
 * which is the whole point of a saved import. (There's no CSP meta in the app, so this
 * is about offline/self-hosting, not policy.)
 */
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * Where pdf.js fetches its WASM image decoders from (trailing slash required).
 *
 * Scans are the whole point here, and pdf.js decodes JPEG2000 (openjpeg) and JBIG2
 * images in WebAssembly — which almost every IMSLP scan uses. With no wasmUrl the
 * decoder never loads, so the image never becomes ready and the page paints WHITE with
 * pdf.js only logging "Dependent image isn't ready yet": a blank sheet, no error.
 *
 * Served from public/ (staged by scripts/copy-pdfjs-wasm.mjs) because pdf.js requests
 * these by exact filename, which rules out Vite's content-hashed asset pipeline. Same
 * reasoning as the worker above: same-origin, so the reader still works offline.
 */
const WASM_URL = "/pdfjs/wasm/";

export { pdfjsLib };
export type PdfDoc = Awaited<ReturnType<typeof loadPdf>>;

/**
 * Load a PDF from raw bytes. Copies into a fresh buffer because pdf.js detaches (and
 * transfers) the ArrayBuffer it is handed — reusing the original elsewhere would fail.
 *
 * `bitmaps: false` turns OFF pdf.js's ImageBitmap path, and exists for ONE reason: it is the
 * only shape of decoded image that can arrive at the canvas as nothing at all. pdf.js hands a
 * decoded image over as either raw pixel bytes or an `ImageBitmap`, and for the bitmap shape it
 * sets `data: null` and puts the pixels in `bitmap`. If that bitmap is missing on arrival, the
 * draw code takes the raw-bytes branch on a null and throws
 * `null is not an object (evaluating 'a.length')` out of `convertBlackAndWhiteToRGBA` — the
 * 1-bit branch, i.e. exactly the bilevel images every scanned score is made of. Without bitmaps
 * every image comes back as bytes, so a page can be softer or slower but never that. Only the
 * reader's failure fallback passes it (see PdfReader's `safeDecode`).
 */
export function loadPdf(
  bytes: Uint8Array,
  { bitmaps = true }: { bitmaps?: boolean } = {},
) {
  return pdfjsLib
    .getDocument({
      data: new Uint8Array(bytes),
      wasmUrl: WASM_URL,
      isOffscreenCanvasSupported: bitmaps,
    })
    .promise.then((doc) =>
      import.meta.env.DEV ? withHangInjection(doc) : doc,
    );
}

/**
 * DEV ONLY — make this document's renders never settle, on purpose.
 *
 * The reader's worst failure mode is a pdf.js await that neither resolves nor rejects: the page
 * is blank for ever, its filmstrip tile with it, and the background walk stops — silently, with
 * no error to catch. It is what a Web Worker torn down under memory pressure looks like from
 * the page's side, and it is the reported "blank from page 16, even the small preview". It
 * cannot be reproduced by any input, only by fault injection, so the injection lives here rather
 * than being re-improvised the next time.
 *
 * Set `window.__hangFrom = 16` before the document loads (the probe does it with
 * `addInitScript`) and every render from page 16 on hangs. Only the FIRST decode is affected,
 * which is the honest model: the document you are holding is dead, a fresh one is fine — so
 * this also exercises the RECOVERY, since a render deadline is reported as a failure and
 * `noteRenderFailure` re-decodes once, building a new worker.
 *
 * `import.meta.env.DEV` is a compile-time constant, so the call above folds to `doc` and this
 * whole function is eliminated from a production build (asserted by grepping `dist/`).
 *
 * See `renderDeadline.ts` for what this exists to prove, and `src/dev/probeReadForward.mjs`.
 */
function withHangInjection<T>(realDoc: T): T {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc = realDoc as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  const from = Number(w.__hangFrom ?? 0);
  const decodeNo = (w.__pdfDecodeNo = Number(w.__pdfDecodeNo ?? 0) + 1);
  if (!from || decodeNo > 1) return realDoc;
  console.warn(
    `[hang-injection] decode #${decodeNo}: renders from page ${from} will never settle`,
  );
  const realGetPage = doc.getPage.bind(doc);
  doc.getPage = async (n: number) => {
    const pg = await realGetPage(n);
    if (n < from) return pg;
    pg.render = () => ({ promise: new Promise(() => {}), cancel: () => {} });
    return pg;
  };
  return doc as T;
}

/** Page count + first-page intrinsic size (PDF points). Recorded at import time as the
 *  fixed reference frame later annotations normalise against. Matches importCapture's
 *  PdfMetaFn signature. */
export async function pdfMeta(
  bytes: Uint8Array,
): Promise<{ pageCount: number; intrinsicW: number; intrinsicH: number }> {
  const doc = await loadPdf(bytes);
  try {
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    return {
      pageCount: doc.numPages,
      intrinsicW: vp.width,
      intrinsicH: vp.height,
    };
  } finally {
    void doc.loadingTask.destroy();
  }
}
