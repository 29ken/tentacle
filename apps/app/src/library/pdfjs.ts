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

/** Load a PDF from raw bytes. Copies into a fresh buffer because pdf.js detaches (and
 *  transfers) the ArrayBuffer it is handed — reusing the original elsewhere would fail. */
export function loadPdf(bytes: Uint8Array) {
  return pdfjsLib.getDocument({ data: new Uint8Array(bytes), wasmUrl: WASM_URL }).promise;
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
    return { pageCount: doc.numPages, intrinsicW: vp.width, intrinsicH: vp.height };
  } finally {
    void doc.loadingTask.destroy();
  }
}
