/**
 * Import a file the user brought into the app (an IMSLP download, or any picked
 * file) and route it by what it actually is — the fork that makes "Both" work:
 *
 *   PDF  → a view-only scan → pinned locally and read in the in-app pdf.js reader.
 *   MusicXML / .mxl → real notation → the EXISTING server import pipeline
 *                     (importScore → user_scores → timeline → gradeable play-along).
 *
 * We sniff the leading bytes rather than trust the filename/extension, because an
 * IMSLP download can arrive named anything. Keeping the two arms in one capture
 * action is what lets a single "import" surface either a readable scan or a fully
 * gradeable piece with no PDF-specific code touching the notation path.
 */
import { importScore } from "../api/imports.ts";
import { base64FromBytes, hashBytes, useImports, type SavedImport } from "../state/useImports.ts";
import type { LibraryScore } from "../api/client.ts";
import { isOversampled } from "./scan/oversampled.ts";

export type SniffedFormat = "pdf" | "xml" | "mxl" | "unknown";

const isWs = (b: number): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;

/** Identify a score file from its magic bytes: %PDF, a zip (`.mxl` container), or an
 *  XML document (raw MusicXML). Extension-independent. */
export function sniffFormat(bytes: Uint8Array): SniffedFormat {
  if (bytes.length < 4) return "unknown";
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf"; // %PDF
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "mxl"; // PK.. zip = .mxl
  let i = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3; // UTF-8 BOM
  while (i < bytes.length && isWs(bytes[i])) i++;
  if (bytes[i] === 0x3c) return "xml"; // '<' → <?xml … / <score-partwise …
  return "unknown";
}

/** Provenance for a captured file (an IMSLP work, or a plain device file). */
export interface CaptureMeta {
  title: string;
  composer?: string | null;
  source: string; // "imslp" | "file"
  ext_id?: string | null;
  workUid?: string | null;
  externalUrl?: string | null;
  license?: string | null;
}

export interface CaptureResult {
  format: SniffedFormat;
  /** Set when a PDF was pinned locally (read-only). */
  savedImport?: SavedImport;
  /** Set when a MusicXML/.mxl was imported into the gradeable library. */
  score?: LibraryScore;
  error?: string;
}

/** Reads a PDF's page count + first-page intrinsic size (PDF points). Injected so
 *  the router stays testable without pulling in pdf.js; the reader module supplies
 *  the real pdf.js-backed implementation. */
export type PdfMetaFn = (
  bytes: Uint8Array,
) => Promise<{ pageCount: number; intrinsicW: number; intrinsicH: number }>;

/**
 * Capture raw bytes into the app (used by the native IMSLP capture, which hands back
 * bytes, not a File). `pdfMeta` is only invoked for PDFs. Never throws for an expected
 * outcome — a bad file or a failed server import comes back as `result.error`.
 *
 * `srcUri` is the file those bytes were read from, when there is one. Pass it: a PDF is then
 * pinned by copying the file, instead of re-encoding the whole thing to base64 to push back
 * over the bridge. The caller still needs the bytes here (the id is a content hash, and
 * pdf.js has to measure page one), but only once and only as an ArrayBuffer.
 */
export async function captureBytes(
  bytes: Uint8Array,
  filename: string,
  meta: CaptureMeta,
  pdfMeta: PdfMetaFn,
  srcUri?: string,
): Promise<CaptureResult> {
  const format = sniffFormat(bytes);

  if (format === "pdf") {
    // A scan carrying far more detail than any screen can use is the one file that can run the
    // reader out of memory a page at a time — a 1200-dpi bilevel plate is ~384 MB of RGBA per
    // page decoded, from a file only megabytes on disk. Cut it down ONCE, here, so every later
    // open is cheap; see `scan/oversampled.ts`. Loaded lazily because it is a rare document and
    // this module is deliberately free of pdf.js. Best effort throughout: on any failure the
    // original is kept, since a heavy score still opens and a broken one does not.
    let source = bytes;
    let sourceUri = srcUri;
    if (isOversampled(bytes)) {
      try {
        const { resampleOversampledPdf } = await import("./scan/resamplePdf.ts");
        const reduced = await resampleOversampledPdf(bytes);
        if (reduced?.length) {
          source = reduced;
          sourceUri = undefined; // resampled bytes exist only in JS — there is no file to copy
        }
      } catch {
        /* keep the original */
      }
    }

    const id = await hashBytes(source);
    let pages: Awaited<ReturnType<PdfMetaFn>>;
    try {
      pages = await pdfMeta(source);
    } catch {
      return { format, error: "That PDF couldn't be opened." };
    }
    const row = {
      id,
      kind: "pdf" as const,
      title: meta.title,
      composer: meta.composer,
      source: meta.source,
      ext_id: meta.ext_id,
      workUid: meta.workUid,
      externalUrl: meta.externalUrl,
      license: meta.license,
      byteSize: source.length,
      pageCount: pages.pageCount,
      intrinsicW: pages.intrinsicW,
      intrinsicH: pages.intrinsicH,
    };
    // When the file is still on disk (an IMSLP download, a shared PDF) pin it by COPYING it.
    // `base64FromBytes` would build a string a third larger than the scan and hand it back
    // across the bridge to be decoded and written — on a 40 MB scan that alone is enough to
    // hang the app. Bytes that only ever existed in JS (a page edit) have no file to copy.
    const store = useImports.getState();
    const saved = sourceUri
      ? await store.addFile(row, sourceUri)
      : await store.add(row, base64FromBytes(source));
    return saved
      ? { format, savedImport: saved }
      : { format, error: "Couldn't save the file on this device." };
  }

  if (format === "xml" || format === "mxl") {
    try {
      const name = filename || (format === "mxl" ? "score.mxl" : "score.musicxml");
      const score = await importScore(new File([bytes as BlobPart], name), {
        title: meta.title,
        composer: meta.composer ?? undefined,
      });
      return { format, score };
    } catch (e) {
      return { format, error: e instanceof Error ? e.message : "Import failed." };
    }
  }

  return { format, error: "That file isn't a PDF or a MusicXML score." };
}

/** Capture a picked File — reads its bytes, then routes exactly like captureBytes. */
export async function captureFile(
  file: File,
  meta: CaptureMeta,
  pdfMeta: PdfMetaFn,
): Promise<CaptureResult> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { format: "unknown", error: "Couldn't read that file." };
  }
  return captureBytes(bytes, file.name, meta, pdfMeta);
}
