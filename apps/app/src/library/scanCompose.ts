import type { ExportCanvas, ExportPageSource } from "./annot/exportPdf.ts";
import { emptyDoc } from "./annot/types.ts";
import { isIdentityPlan, type PlanPage } from "./reader/pagePlan.ts";

/**
 * Rasterise a scan's ARRANGEMENT into PDF bytes, with no reader around it.
 *
 * WHY IT EXISTS: a page plan changes what the app shows without touching the file (see
 * `reader/pagePlan.ts`), which leaves one honest question — what leaves the app? Inside the
 * reader, "Export PDF" already goes through the plan. The Library's own share hands over the
 * pinned file, so on an arranged scan it would send the pages the player deleted: the same
 * sheet, two different answers depending on which button they reached for. This is the second
 * answer made to match the first.
 *
 * IT IS ONLY FOR ARRANGED SCANS. An unarranged one still shares its actual bytes — the
 * original file, losslessly, with no rasterise — and callers check that first (`isIdentityPlan`
 * is re-checked here so a caller cannot forget). Rasterising a document nobody has re-arranged
 * would be a strictly worse file for no reason.
 *
 * The pages are written CLEAN. This is the scan as the player has arranged it, which is what
 * the Library's share has always meant; the marked PDF is the reader's export, where the
 * choice is offered explicitly.
 */
export async function composeArrangedScan(bytes: Uint8Array, pages: readonly PlanPage[]): Promise<Uint8Array | null> {
  // Dynamic, not static: this module is reachable from the entry (LibraryHome →
  // bulkActions → here), and a static edge to pdfjs.ts put the whole PDF engine in
  // the boot preload of every launch — the tuner included (audit b3#43). Composing
  // a scan is the only thing here that needs it, and it is never the first thing
  // a launch does. The flattener goes the same way for the same reason: it pulls the
  // ink geometry, the fountain outline and the PDF writer with it, and a static edge
  // here kept all of that in the entry chunk after pdf.js had left it.
  const [{ loadPdf }, { EXPORT_JPEG_QUALITY, exportAnnotatedPdf }] = await Promise.all([
    import("./pdfjs.ts"),
    import("./annot/exportPdf.ts"),
  ]);
  const doc = await loadPdf(bytes);
  try {
    // A plan naming a page the file lacks cannot be honoured, and a plan that shows the file
    // as it is has nothing to do — in both cases the caller should send the file itself.
    if (pages.length === 0 || pages.some((p) => p.src > doc.numPages)) return null;
    if (isIdentityPlan(pages, doc.numPages)) return null;

    const source: ExportPageSource = {
      pageCount: doc.numPages,
      pageSize: async (n) => {
        const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
        return { width: vp.width, height: vp.height };
      },
      renderPage: async (n, px) => {
        const pg = await doc.getPage(n);
        // The same clean-slate rule the reader lives by: pdf.js's decoded image objects do not
        // survive a previous render, and a page drawn without this comes out white.
        pg.cleanup();
        try {
          const base = pg.getViewport({ scale: 1 });
          const canvas = document.createElement("canvas");
          canvas.width = px.width;
          canvas.height = px.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            await pg.render({ canvas, canvasContext: ctx, viewport: pg.getViewport({ scale: px.width / base.width }) })
              .promise;
          }
          return canvas as unknown as ExportCanvas;
        } finally {
          // Hand the ~35MB decode back before the next page asks for its own, or a forty-page
          // share accumulates the whole document and the tab is killed part-way through.
          try {
            pg.cleanup();
          } catch {
            /* best effort */
          }
        }
      },
      cropPage: async (full, r) => {
        const cut = document.createElement("canvas");
        cut.width = r.width;
        cut.height = r.height;
        cut
          .getContext("2d")
          ?.drawImage(full as unknown as HTMLCanvasElement, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
        return cut as unknown as ExportCanvas;
      },
      encodeJpeg: (canvas, quality) =>
        new Promise<Uint8Array>((resolve, reject) => {
          (canvas as unknown as HTMLCanvasElement).toBlob(
            (blob) => {
              if (!blob) {
                reject(new Error("couldn't encode a page"));
                return;
              }
              blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject);
            },
            "image/jpeg",
            quality,
          );
        }),
    };

    return await exportAnnotatedPdf(emptyDoc("arranged"), source, {
      plan: [...pages],
      marks: false,
      quality: EXPORT_JPEG_QUALITY,
    });
  } finally {
    void doc.loadingTask.destroy();
  }
}
