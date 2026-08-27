import { describe, expect, it, vi } from "vitest";

import {
  DOWNSAMPLE_DPI,
  isOversampled,
  MAX_RESAMPLE_PX,
  OVERSAMPLE_LIMIT_PX,
  peakImagePixels,
  resampleScan,
  targetPixels,
  type RasterPage,
} from "./oversampled.ts";

const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** One image XObject, shaped exactly like the ones in the IMSLP scan that caused the crash. */
const imageObj = (num: number, w: number, h: number): string =>
  `${num} 0 obj << /Type /XObject /Subtype /Image /Name /Im0 /Filter [ /CCITTFaxDecode ] ` +
  `/DecodeParms [ << /K -1 /BlackIs1 false /Columns ${w} /Rows ${h} >> ] ` +
  `/Width ${w} /Height ${h} /ColorSpace 10 0 R /BitsPerComponent 1 /Length 9 0 R >>\nstream\n` +
  `\xff\xff\xff\xff\nendstream endobj\n`;

/** A page object carrying the ProcSet array whose /ImageB and /ImageC must NOT be measured. */
const pageObj = (num: number): string =>
  `${num} 0 obj << /Type /Page /Resources << /ProcSet [ /PDF /Text /ImageB /ImageC ] ` +
  `/XObject << /Im0 5 0 R >> >> /MediaBox [ 0 0 511.74 676.14 ] >> endobj\n`;

const pdf = (body: string): Uint8Array => bytes(`%PDF-1.4\n${body}trailer\n%%EOF\n`);

describe("peakImagePixels", () => {
  it("reads the dimensions of a scan's page image", () => {
    // The real file: 8529 x 11269 = 96.1 MP, a 1200-dpi bilevel plate.
    expect(peakImagePixels(pdf(pageObj(1) + imageObj(5, 8529, 11269)))).toBe(8529 * 11269);
  });

  it("reports the LARGEST image, not the first one it meets", () => {
    const doc = pdf(imageObj(5, 800, 600) + imageObj(6, 8529, 11269) + imageObj(7, 100, 100));
    expect(peakImagePixels(doc)).toBe(8529 * 11269);
  });

  it("ignores the /ImageB and /ImageC of a ProcSet array", () => {
    // These name a procedure set, not an image, and carry no size at all. Matching them would
    // read whatever /Width happened to sit nearby.
    expect(peakImagePixels(pdf(pageObj(1)))).toBe(0);
  });

  it("returns 0 for a vector score, which has no images to measure", () => {
    const vector = pdf(`1 0 obj << /Type /Page /Contents 2 0 R >> endobj\n`);
    expect(peakImagePixels(vector)).toBe(0);
  });

  it("does not read a neighbouring object's numbers", () => {
    // The image object itself has no /Width; the bound (its own `obj`…`stream`) must stop the
    // scan from reaching back into the previous object's.
    const doc = pdf(
      `4 0 obj << /Width 9999 /Height 9999 >> endobj\n` +
        `5 0 obj << /Type /XObject /Subtype /Image >>\nstream\nx\nendstream endobj\n`,
    );
    expect(peakImagePixels(doc)).toBe(0);
  });

  it("does not let an /Image inside one object's stream data borrow the next object's size", () => {
    // Binary stream data can contain any token. An /Image met after a `stream` and before the
    // next `obj` belongs to no dictionary, so the following object's numbers are not its own.
    const doc = pdf(
      `5 0 obj << /Type /XObject /Subtype /Image >>\nstream\n/Image \nendstream endobj\n` +
        `6 0 obj << /Width 9999 /Height 9999 >>\nstream\nx\nendstream endobj\n`,
    );
    expect(peakImagePixels(doc)).toBe(0);
  });

  it("skips a dictionary that runs past the per-object bound rather than decoding it", () => {
    const padded =
      `5 0 obj << /Type /XObject /Subtype /Image ${" ".repeat(5000)} /Width 9999 /Height 9999 >>\n` +
      `stream\nx\nendstream endobj\n`;
    expect(peakImagePixels(pdf(padded))).toBe(0);
  });

  it("stays linear on a file that is nothing but /Image tokens — the crafted import", () => {
    // 2 MB of `/Image ` with no `obj` and no `stream`. The old forward-search-per-hit scan was
    // bytes² here — never returning on the main thread, so iOS killed the WebView. Each token
    // must now cost a bounded amount of work regardless of what follows it.
    const hostile = bytes(`%PDF-1.4\n${"/Image ".repeat(300_000)}`);
    const t0 = performance.now();
    expect(peakImagePixels(hostile)).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it("stays linear when every token has an obj but no stream ever comes", () => {
    const hostile = bytes(`%PDF-1.4\n${"1 0 obj /Image ".repeat(150_000)}`);
    const t0 = performance.now();
    expect(peakImagePixels(hostile)).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it("still measures every image of a long, ordinary scan", () => {
    let body = "";
    for (let n = 0; n < 200; n += 1) body += pageObj(n * 2 + 1) + imageObj(n * 2 + 2, 2704, 3536);
    body += imageObj(999, 8529, 11269);
    expect(peakImagePixels(pdf(body))).toBe(8529 * 11269);
  });
});

describe("isOversampled", () => {
  it("catches the 1200-dpi plate that ran the reader out of memory", () => {
    expect(isOversampled(pdf(imageObj(5, 8529, 11269)))).toBe(true);
  });

  it("leaves an ordinary 300-dpi scan completely alone", () => {
    // The IMSLP scan saved the same morning: 2704 x 3536 = 9.6 MP, ~38 MB a page decoded.
    expect(isOversampled(pdf(imageObj(5, 2704, 3536)))).toBe(false);
  });

  it("leaves a 600-dpi scan alone — heavy, but survivable a page at a time", () => {
    // US Letter at 600 dpi: 5100 x 6600 = 33.7 MP, deliberately under the line.
    expect(5100 * 6600).toBeLessThan(OVERSAMPLE_LIMIT_PX);
    expect(isOversampled(pdf(imageObj(5, 5100, 6600)))).toBe(false);
  });

  it("leaves a vector score alone", () => {
    expect(isOversampled(pdf(`1 0 obj << /Type /Page >> endobj\n`))).toBe(false);
  });
});

describe("targetPixels", () => {
  it("resamples to 300 dpi — points over 72, times the dpi", () => {
    // US Letter, 612 x 792 pt.
    expect(targetPixels(612, 792)).toEqual({ width: 2550, height: 3300 });
  });

  it("uses the page's own size, so a smaller plate stays smaller", () => {
    // The crash file's MediaBox.
    const { width, height } = targetPixels(511.74, 676.14);
    expect(width).toBe(Math.round((511.74 / 72) * DOWNSAMPLE_DPI));
    expect(height).toBe(Math.round((676.14 / 72) * DOWNSAMPLE_DPI));
    expect(width * height).toBeLessThan(MAX_RESAMPLE_PX);
  });

  it("cuts the resampled page below the canvas WKWebView will silently refuse", () => {
    const huge = targetPixels(4000, 6000); // a poster-sized plate
    expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_RESAMPLE_PX);
  });

  it("keeps the page's shape when it backs off", () => {
    const before = 4000 / 6000;
    const after = targetPixels(4000, 6000);
    expect(after.width / after.height).toBeCloseTo(before, 2);
  });

  it("cuts the crash file's per-page decode by well over an order of magnitude", () => {
    const { width, height } = targetPixels(511.74, 676.14);
    expect((8529 * 11269) / (width * height)).toBeGreaterThan(10);
  });
});

describe("resampleScan", () => {
  const page = (n: number): RasterPage => ({ jpeg: Uint8Array.of(n), width: 10, height: 20 });

  it("walks every page in order and encodes the result", async () => {
    const seen: number[] = [];
    const encode = vi.fn(() => Uint8Array.of(1, 2, 3));
    const out = await resampleScan(
      3,
      async (n) => {
        seen.push(n);
        return page(n);
      },
      encode,
    );
    expect(seen).toEqual([1, 2, 3]);
    expect(encode).toHaveBeenCalledWith([page(1), page(2), page(3)]);
    expect(out).toEqual(Uint8Array.of(1, 2, 3));
  });

  it("renders strictly one page at a time — two at once is the failure being fixed", async () => {
    let live = 0;
    let peak = 0;
    await resampleScan(
      4,
      async (n) => {
        live += 1;
        peak = Math.max(peak, live);
        await Promise.resolve();
        live -= 1;
        return page(n);
      },
      () => Uint8Array.of(0),
    );
    expect(peak).toBe(1);
  });

  it("keeps the original when a page will not resample, rather than dropping it", async () => {
    const encode = vi.fn(() => Uint8Array.of(9));
    const out = await resampleScan(3, async (n) => (n === 2 ? null : page(n)), encode);
    expect(out).toBeNull();
    expect(encode).not.toHaveBeenCalled();
  });

  it("does nothing for a document with no pages", async () => {
    expect(await resampleScan(0, async () => page(1), () => Uint8Array.of(1))).toBeNull();
  });
});
