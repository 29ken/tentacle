import { describe, expect, it } from "vitest";
import { sniffFormat } from "./importCapture.ts";

const bytes = (...b: number[]) => new Uint8Array(b);
const ascii = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

describe("sniffFormat", () => {
  it("detects a PDF by its %PDF header", () => {
    expect(sniffFormat(ascii("%PDF-1.7\n..."))).toBe("pdf");
  });

  it("detects a .mxl (zip) container by the PK header", () => {
    expect(sniffFormat(bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00))).toBe("mxl");
  });

  it("detects raw MusicXML from the XML prolog", () => {
    expect(sniffFormat(ascii('<?xml version="1.0"?><score-partwise/>'))).toBe("xml");
  });

  it("detects XML that opens straight on an element", () => {
    expect(sniffFormat(ascii("<score-partwise/>"))).toBe("xml");
  });

  it("skips a UTF-8 BOM and leading whitespace before the '<'", () => {
    expect(sniffFormat(new Uint8Array([0xef, 0xbb, 0xbf, ...ascii("  \n<?xml?>")]))).toBe("xml");
  });

  it("returns unknown for anything else, and for truncated input", () => {
    expect(sniffFormat(ascii("not a score at all"))).toBe("unknown");
    expect(sniffFormat(bytes(0x00, 0x01))).toBe("unknown");
    expect(sniffFormat(new Uint8Array())).toBe("unknown");
  });
});
