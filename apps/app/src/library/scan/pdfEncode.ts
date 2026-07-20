/**
 * Wrap already-encoded JPEG page images into a multi-page PDF, with no dependencies.
 *
 * WHY a PDF and not a new "image" import kind: the app already has a complete,
 * finished pipeline for PDFs — content-addressed pinning + dedup in
 * state/useImports.ts, routing in library/importCapture.ts, and a pdf.js reader.
 * Emitting a camera scan as a PDF lets it ride those rails untouched. The
 * alternative — teaching the store a second kind and writing a second viewer —
 * costs far more than this file and forks every downstream feature (annotations,
 * setlists) into two cases forever.
 *
 * The trick that keeps this ~200 lines instead of a library: a JPEG's compressed
 * bytes ARE a valid PDF image stream. `/Filter /DCTDecode` tells the reader the
 * stream is JPEG data, so we embed the input verbatim — no decode, no re-encode,
 * no quality loss, and no entropy coder to write. Everything else here is just
 * PDF's object/xref bookkeeping, which is plain ASCII.
 *
 * Deliberately narrow: no compression of the structural objects, no object
 * streams, no metadata, no encryption. Just enough valid PDF for pdf.js (and
 * Preview/Acrobat) to render N scanned pages.
 */

/** One scanned page: the JPEG bytes plus the image's pixel dimensions. */
export interface JpegPage {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

/**
 * US Letter height in PDF points — the long edge every page is scaled to.
 *
 * Why bother picking a sane point size at all, when the image would render the
 * same at any MediaBox? Because useImports records the FIRST page's intrinsic
 * size (`intrinsicW`/`intrinsicH`, in points) at import time as the fixed
 * reference frame that later annotations normalise against. A scan whose pages
 * came out 3024pt tall because we echoed pixel counts would be permanently odd
 * next to real IMSLP PDFs — same ink, different coordinate space. Letter-height
 * keeps scans dimensionally comparable to the sheet music they sit beside.
 */
const PAGE_LONG_EDGE = 792;

/**
 * The MediaBox, in PDF points, that `jpegPagesToPdf` will give a page of this pixel size.
 *
 * Exported so a caller can know a scan's page geometry WITHOUT parsing the PDF back. That
 * sounds like a convenience and is actually a hang fix. `useImports` wants the first page's
 * intrinsic size at save time, and the obvious way to get it is to run the finished bytes
 * back through pdf.js — which means a dynamic `import()` on the save path, nested inside a
 * component that is itself lazily loaded. This project has already been bitten by exactly
 * that shape: in WKWebView such an import can simply never settle, and here it would strand
 * the user on "Saving…" with Cancel disabled and several unsaved photographs, force-quit the
 * only way out. Since we ENCODED these pages, their geometry is something we know rather
 * than something we need to rediscover, so the honest fix is to not ask the question.
 *
 * Kept next to the code that writes the MediaBox so the two cannot drift: this function and
 * the writer below must agree, and `pdfEncode.test.ts` pins that they do.
 */
export function pdfPageBox(width: number, height: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = PAGE_LONG_EDGE / Math.max(width, height);
  return { width: width * scale, height: height * scale };
}

/** Colour spaces we can name from a JPEG's component count. */
type PdfColorSpace = "/DeviceGray" | "/DeviceRGB" | "/DeviceCMYK";

/**
 * Read the component count out of the JPEG's Start-Of-Frame marker to pick the
 * matching PDF colour space.
 *
 * This is not optional polish: declaring /DeviceRGB over a 1-component (grayscale)
 * JPEG makes readers reject the image or render garbage, because the declared
 * samples-per-pixel disagrees with what DCTDecode actually produces. A scanner
 * pipeline that thresholds to gray is exactly the case that would hit it.
 *
 * We walk the marker chain rather than scanning for 0xFFC0 blindly — the byte pair
 * can occur inside entropy-coded data or a thumbnail in an APPn segment.
 */
export function jpegColorSpace(jpeg: Uint8Array): PdfColorSpace {
  // Not a JPEG (no SOI) — fall back to RGB rather than throwing; the caller's
  // bytes come from its own encoder, so a mismatch here is a bug, not user input.
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return "/DeviceRGB";

  let i = 2;
  while (i + 3 < jpeg.length) {
    if (jpeg[i] !== 0xff) {
      i++; // resync: fill bytes / padding between segments
      continue;
    }
    let marker = jpeg[i + 1];
    // 0xFF is legal padding before a marker; skip runs of it.
    let j = i + 1;
    while (marker === 0xff && j + 1 < jpeg.length) {
      j++;
      marker = jpeg[j];
    }

    // Standalone markers carry no length payload.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i = j + 1;
      continue;
    }

    const lenAt = j + 1;
    if (lenAt + 1 >= jpeg.length) break;
    const len = (jpeg[lenAt] << 8) | jpeg[lenAt + 1];
    if (len < 2) break; // malformed; stop rather than loop forever

    // SOF0/1/2/3, 5/6/7, 9/10/11, 13/14/15 are frame headers. 0xC4 (DHT),
    // 0xC8 (JPG) and 0xCC (DAC) share the range but are NOT frame headers.
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      // SOF payload: precision(1) height(2) width(2) numComponents(1)
      const comps = jpeg[lenAt + 2 + 5];
      if (comps === 1) return "/DeviceGray";
      if (comps === 4) return "/DeviceCMYK";
      return "/DeviceRGB";
    }

    // Once we reach the scan, no more headers worth parsing.
    if (marker === 0xda) break;
    i = lenAt + len;
  }
  return "/DeviceRGB";
}

/** Format a number for PDF syntax: fixed notation, no exponent, no trailing zeros. */
function num(n: number): string {
  const s = n.toFixed(4);
  return s.replace(/\.?0+$/, "") || "0";
}

/**
 * Append-only byte builder that tracks its own length.
 *
 * The whole file is assembled as a list of byte chunks and offsets are read off
 * `length` as we append. Offsets must NEVER be derived from a JS string's
 * `.length`: JS strings are UTF-16 code units, so any multi-byte character would
 * desync every xref entry after it and silently produce an unopenable file. All
 * structural syntax we emit is ASCII (1 byte per char) and the only non-ASCII
 * bytes go in verbatim as raw chunks, so the two can never disagree.
 */
function sink() {
  const chunks: Uint8Array[] = [];
  let length = 0;
  return {
    get length() {
      return length;
    },
    /** Append ASCII text. Non-ASCII input would break offset accounting, so it is
     *  masked out rather than silently widened. */
    ascii(text: string): void {
      const bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0x7f;
      chunks.push(bytes);
      length += bytes.length;
    },
    raw(bytes: Uint8Array): void {
      chunks.push(bytes);
      length += bytes.length;
    },
    done(): Uint8Array {
      const out = new Uint8Array(length);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      return out;
    },
  };
}

/**
 * Build a PDF containing one page per input JPEG, each image scaled to fill its
 * page. Throws on empty input — an empty PDF is never what the caller wanted, and
 * failing loudly beats pinning a zero-page file the reader can't open.
 *
 * Object layout (1-indexed, N pages):
 *   1              Catalog
 *   2              Pages tree
 *   3 + 3i         Page i
 *   4 + 3i         Contents stream for page i
 *   5 + 3i         Image XObject for page i (the JPEG, verbatim)
 */
export function jpegPagesToPdf(pages: JpegPage[]): Uint8Array {
  if (pages.length === 0) throw new Error("jpegPagesToPdf: needs at least one page");

  const n = pages.length;
  const objCount = 2 + n * 3;
  const out = sink();
  // offsets[k] = byte offset of object k (index 0 unused / the free head entry).
  const offsets = new Array<number>(objCount + 1).fill(0);

  const startObj = (id: number): void => {
    offsets[id] = out.length;
    out.ascii(`${id} 0 obj\n`);
  };
  const endObj = (): void => out.ascii("endobj\n");

  out.ascii("%PDF-1.4\n");
  // Conventional binary marker: tells naive tools this file is not plain text so
  // they never transfer it in text mode (which would rewrite the JPEG's newlines).
  out.raw(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const pageObjId = (i: number): number => 3 + i * 3;

  startObj(1);
  out.ascii("<< /Type /Catalog /Pages 2 0 R >>\n");
  endObj();

  const kids = pages.map((_, i) => `${pageObjId(i)} 0 R`).join(" ");
  startObj(2);
  out.ascii(`<< /Type /Pages /Count ${n} /Kids [${kids}] >>\n`);
  endObj();

  for (let i = 0; i < n; i++) {
    const page = pages[i];
    if (!(page.width > 0) || !(page.height > 0)) {
      throw new Error(`jpegPagesToPdf: page ${i} has a non-positive size`);
    }
    const pid = pageObjId(i);
    const contentId = pid + 1;
    const imageId = pid + 2;

    // Scale so the long edge is exactly PAGE_LONG_EDGE, preserving aspect. A
    // portrait scan gets a Letter-tall page; a landscape one gets a Letter-wide
    // page. The image then fills the MediaBox exactly, so there are no margins to
    // account for when mapping annotation coordinates back to pixels.
    // Via `pdfPageBox` rather than inline, so the geometry a caller can predict and the
    // geometry actually written are the same expression rather than two copies of it.
    const { width: pw, height: ph } = pdfPageBox(page.width, page.height);

    startObj(pid);
    out.ascii(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(pw)} ${num(ph)}]` +
        ` /Resources << /XObject << /Im0 ${imageId} 0 R >> >>` +
        ` /Contents ${contentId} 0 R >>\n`,
    );
    endObj();

    // PDF user space has its origin bottom-left and `Do` paints the image into the
    // unit square, so the cm matrix both scales it to the page and places it there.
    const content = `q ${num(pw)} 0 0 ${num(ph)} 0 0 cm /Im0 Do Q\n`;
    startObj(contentId);
    out.ascii(`<< /Length ${content.length} >>\nstream\n`);
    out.ascii(content);
    out.ascii("endstream\n");
    endObj();

    // The JPEG goes in byte-for-byte: DCTDecode IS the JPEG decoder, so the
    // compressed data needs no transformation at all.
    startObj(imageId);
    out.ascii(
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height}` +
        ` /ColorSpace ${jpegColorSpace(page.jpeg)} /BitsPerComponent 8` +
        ` /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
    );
    out.raw(page.jpeg);
    out.ascii("\nendstream\n");
    endObj();
  }

  // Classic cross-reference table. Every entry is exactly 20 bytes — 10-digit
  // offset, space, 5-digit generation, space, type, 2-byte EOL — and readers do
  // seek by that fixed stride, so the padding is load-bearing, not cosmetic.
  const xrefAt = out.length;
  out.ascii(`xref\n0 ${objCount + 1}\n`);
  out.ascii("0000000000 65535 f\r\n");
  for (let id = 1; id <= objCount; id++) {
    out.ascii(`${String(offsets[id]).padStart(10, "0")} 00000 n\r\n`);
  }
  out.ascii(`trailer\n<< /Size ${objCount + 1} /Root 1 0 R >>\n`);
  out.ascii(`startxref\n${xrefAt}\n%%EOF`);

  return out.done();
}
