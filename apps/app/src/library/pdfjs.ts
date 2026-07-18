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

export { pdfjsLib };
export type PdfDoc = Awaited<ReturnType<typeof loadPdf>>;

/** Load a PDF from raw bytes. Copies into a fresh buffer because pdf.js detaches (and
 *  transfers) the ArrayBuffer it is handed — reusing the original elsewhere would fail. */
export function loadPdf(bytes: Uint8Array) {
  return pdfjsLib.getDocument({ data: new Uint8Array(bytes) }).promise;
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
