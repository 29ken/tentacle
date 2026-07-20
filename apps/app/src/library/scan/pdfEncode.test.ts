import { describe, expect, it } from "vitest";
import { jpegColorSpace, jpegPagesToPdf, type JpegPage } from "./pdfEncode.ts";

/**
 * Decode bytes as latin1 so byte offsets and string indices stay 1:1 — a UTF-8
 * decode would collapse the embedded JPEG's high bytes and make every offset
 * assertion below meaningless.
 */
function latin1(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** Index of a byte subsequence, or -1 — used to prove the JPEG survived verbatim. */
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * A structurally valid JPEG skeleton: SOI, a decoy APP0 whose payload contains a
 * fake SOF0 marker, a real SOF0 with `components`, then a scan and EOI.
 *
 * The decoy exists so the colour-space test actually exercises marker walking — a
 * naive `indexOf(0xFFC0)` would find the APP0 payload first and report the wrong
 * component count.
 */
function fakeJpeg(components: number, tag: number, withDecoy = true): Uint8Array {
  const b: number[] = [0xff, 0xd8];
  if (withDecoy) {
    const decoy = [0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03];
    b.push(0xff, 0xe0, 0x00, decoy.length + 2, ...decoy);
  }
  const sofLen = 8 + 3 * components;
  b.push(0xff, 0xc0, (sofLen >> 8) & 0xff, sofLen & 0xff);
  b.push(8, 0x00, 0x40, 0x00, 0x40, components);
  for (let c = 0; c < components; c++) b.push(c + 1, 0x11, 0x00);
  // A scan whose "entropy data" deliberately contains bytes that look like PDF
  // syntax and structural markers, to prove nothing rewrites the stream.
  b.push(0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00);
  b.push(tag, 0x0a, 0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d, 0xff, 0x00, tag);
  b.push(0xff, 0xd9);
  return new Uint8Array(b);
}

function page(width: number, height: number, components = 3, tag = 0xab): JpegPage {
  return { jpeg: fakeJpeg(components, tag), width, height };
}

/** Read the xref table back out of a generated PDF, following `startxref`. */
function parseXref(pdf: Uint8Array): { xrefAt: number; offsets: number[]; size: number } {
  const text = latin1(pdf);
  const marker = text.lastIndexOf("startxref");
  expect(marker).toBeGreaterThan(-1);
  const xrefAt = Number(/startxref\n(\d+)\n/.exec(text.slice(marker))?.[1]);
  expect(Number.isFinite(xrefAt)).toBe(true);

  const header = /^xref\n0 (\d+)\n/.exec(text.slice(xrefAt));
  expect(header).not.toBeNull();
  const size = Number(header![1]);

  const entriesAt = xrefAt + header![0].length;
  const offsets: number[] = [];
  for (let i = 0; i < size; i++) {
    const entry = text.slice(entriesAt + i * 20, entriesAt + i * 20 + 20);
    expect(entry).toHaveLength(20);
    expect(entry).toMatch(/^\d{10} \d{5} [nf]\r\n$/);
    offsets.push(Number(entry.slice(0, 10)));
  }
  return { xrefAt, offsets, size };
}

describe("jpegPagesToPdf", () => {
  it("writes a %PDF header and a %%EOF terminator", () => {
    const text = latin1(jpegPagesToPdf([page(600, 800)]));
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(text.endsWith("%%EOF")).toBe(true);
  });

  it("throws on an empty page list", () => {
    expect(() => jpegPagesToPdf([])).toThrow(/at least one page/);
  });

  it("throws on a non-positive page size", () => {
    expect(() => jpegPagesToPdf([page(0, 800)])).toThrow(/non-positive/);
  });

  it.each([1, 3])("declares /Count %i and emits that many Page objects", (n) => {
    const pages = Array.from({ length: n }, (_, i) => page(600, 800, 3, 0x10 + i));
    const text = latin1(jpegPagesToPdf(pages));

    expect(text).toContain(`/Type /Pages /Count ${n} `);
    // `/Type /Pages` shares the prefix, so exclude it explicitly.
    expect(text.match(/\/Type \/Page(?!s)/g) ?? []).toHaveLength(n);
    expect(text.match(/\/Subtype \/Image/g) ?? []).toHaveLength(n);
    expect(text.match(/\/Filter \/DCTDecode/g) ?? []).toHaveLength(n);
  });

  it("references every page object from the Pages tree /Kids", () => {
    const pdf = latin1(jpegPagesToPdf([page(600, 800), page(600, 800), page(600, 800)]));
    const kids = /\/Kids \[([^\]]*)\]/.exec(pdf)?.[1];
    expect(kids).toBe("3 0 R 6 0 R 9 0 R");
  });

  it("embeds each JPEG's bytes verbatim", () => {
    const pages = [page(600, 800, 3, 0x11), page(600, 800, 3, 0x22), page(600, 800, 1, 0x33)];
    const pdf = jpegPagesToPdf(pages);
    for (const p of pages) {
      const at = indexOfBytes(pdf, p.jpeg);
      expect(at).toBeGreaterThan(-1);
      // …and the declared /Length matches what was actually written.
      expect(latin1(pdf)).toContain(`/Filter /DCTDecode /Length ${p.jpeg.length} >>`);
    }
  });

  it("xref offsets land exactly on the object headers they claim", () => {
    const pdf = jpegPagesToPdf([page(600, 800, 3, 0x41), page(900, 600, 1, 0x42)]);
    const text = latin1(pdf);
    const { offsets, size } = parseXref(pdf);

    // 2 pages → catalog + pages tree + 3 objects per page = 8, plus the free head.
    expect(size).toBe(9);
    expect(offsets[0]).toBe(0); // the free entry
    for (let id = 1; id < size; id++) {
      expect(offsets[id]).toBeGreaterThan(0);
      expect(text.slice(offsets[id], offsets[id] + `${id} 0 obj\n`.length)).toBe(`${id} 0 obj\n`);
    }
    expect(text).toContain(`/Size ${size} /Root 1 0 R`);
  });

  it("xref offsets stay exact when the JPEG contains high bytes", () => {
    // The regression this guards: computing offsets from a JS string length. The
    // fake JPEGs are full of >0x7F bytes, so a UTF-16/UTF-8 mixup desyncs here.
    const pdf = jpegPagesToPdf([page(600, 800), page(600, 800), page(600, 800)]);
    const text = latin1(pdf);
    const { offsets, size } = parseXref(pdf);
    for (let id = 1; id < size; id++) {
      expect(text.startsWith(`${id} 0 obj`, offsets[id])).toBe(true);
    }
  });

  it("startxref points at the byte where the xref table begins", () => {
    const pdf = jpegPagesToPdf([page(600, 800), page(600, 800)]);
    const { xrefAt } = parseXref(pdf);
    expect(latin1(pdf).slice(xrefAt, xrefAt + 5)).toBe("xref\n");
  });

  it.each([
    [600, 800],
    [900, 600],
    [1000, 1000],
    [1224, 1584],
  ])("scales %ix%i so the long edge is 792pt and the aspect holds", (w, h) => {
    const text = latin1(jpegPagesToPdf([page(w, h)]));
    const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text);
    expect(box).not.toBeNull();
    const pw = Number(box![1]);
    const ph = Number(box![2]);

    expect(Math.max(pw, ph)).toBeCloseTo(792, 3);
    expect(pw / ph).toBeCloseTo(w / h, 3);
    // The content stream must paint the image across exactly that box.
    expect(text).toContain(`q ${box![1]} 0 0 ${box![2]} 0 0 cm /Im0 Do Q`);
  });

  it("records the source pixel dimensions on the image XObject", () => {
    const text = latin1(jpegPagesToPdf([page(1224, 1584)]));
    expect(text).toContain("/Subtype /Image /Width 1224 /Height 1584");
    expect(text).toContain("/BitsPerComponent 8");
  });

  it("names the colour space from the JPEG's component count", () => {
    expect(latin1(jpegPagesToPdf([page(600, 800, 3)]))).toContain("/ColorSpace /DeviceRGB");
    expect(latin1(jpegPagesToPdf([page(600, 800, 1)]))).toContain("/ColorSpace /DeviceGray");
  });

  it("gives each page its own colour space in a mixed document", () => {
    const text = latin1(jpegPagesToPdf([page(600, 800, 3, 0x51), page(600, 800, 1, 0x52)]));
    expect(text.match(/\/ColorSpace \/DeviceRGB/g) ?? []).toHaveLength(1);
    expect(text.match(/\/ColorSpace \/DeviceGray/g) ?? []).toHaveLength(1);
  });
});

describe("jpegColorSpace", () => {
  it("reads the component count from the real SOF, not a decoy inside APP0", () => {
    // The decoy APP0 payload claims 3 components; the true SOF says 1.
    expect(jpegColorSpace(fakeJpeg(1, 0x01, true))).toBe("/DeviceGray");
    expect(jpegColorSpace(fakeJpeg(1, 0x01, false))).toBe("/DeviceGray");
  });

  it("maps 3 components to RGB and 4 to CMYK", () => {
    expect(jpegColorSpace(fakeJpeg(3, 0x01))).toBe("/DeviceRGB");
    expect(jpegColorSpace(fakeJpeg(4, 0x01))).toBe("/DeviceCMYK");
  });

  it("falls back to RGB on bytes that are not a JPEG", () => {
    expect(jpegColorSpace(new Uint8Array([1, 2, 3, 4]))).toBe("/DeviceRGB");
    expect(jpegColorSpace(new Uint8Array(0))).toBe("/DeviceRGB");
    // Truncated after SOI: no SOF to find, must not hang or throw.
    expect(jpegColorSpace(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("/DeviceRGB");
  });
});
