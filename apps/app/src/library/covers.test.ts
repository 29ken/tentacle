import { describe, expect, it } from "vitest";
import { COVER_MAX_PX, COVER_PDF_MAX_BYTES, coverBox, coverIdFor, worthOpening } from "./covers.ts";
import type { LibraryDoc } from "./libraryDocs.ts";
import type { SavedImport } from "../state/useImports.ts";

const scan = (id: string): SavedImport => ({
  id,
  kind: "pdf",
  title: "Sonata",
  source: "file",
  byteSize: 1,
  pageCount: 4,
  intrinsicW: 612,
  intrinsicH: 792,
  addedAt: 0,
});

const doc = (over: Partial<LibraryDoc>): LibraryDoc => ({
  key: "scan:a",
  title: "Sonata",
  kind: "pdf",
  addedAt: 0,
  origin: "import",
  scan: scan("a"),
  ...over,
});

describe("coverIdFor", () => {
  it("covers a PDF held on this device, keyed by its content hash", () => {
    expect(coverIdFor(doc({ scan: scan("deadbeef") }))).toBe("deadbeef");
  });

  it("has nothing to show for a MusicXML score", () => {
    // Drawing one means parsing the whole file through OSMD on the main thread — see
    // coverIdFor's comment. Scores keep their glyph.
    expect(coverIdFor(doc({ kind: "score", scan: undefined }))).toBeNull();
  });

  it("has nothing to show for a piece whose file is on another device", () => {
    expect(coverIdFor(doc({ elsewhere: true }))).toBeNull();
  });

  it("has nothing to show for a PDF document with no scan behind it", () => {
    expect(coverIdFor(doc({ scan: undefined }))).toBeNull();
  });
});

describe("coverBox", () => {
  it("scales a portrait page down to the long edge", () => {
    expect(coverBox(1024, 1325, 320)).toEqual({ w: 247, h: 320 });
  });

  it("scales a landscape page down to the long edge", () => {
    expect(coverBox(1600, 900, 320)).toEqual({ w: 320, h: 180 });
  });

  it("never enlarges a page that is already smaller than the target", () => {
    expect(coverBox(120, 160, 320)).toEqual({ w: 120, h: 160 });
  });

  it("defaults to the stored cover size", () => {
    expect(coverBox(1000, 1000)).toEqual({ w: COVER_MAX_PX, h: COVER_MAX_PX });
  });

  it("falls back to a square for a page with no measurable size", () => {
    // A viewport that came back 0×0 is a broken page, not a reason to divide by zero.
    expect(coverBox(0, 0, 320)).toEqual({ w: 320, h: 320 });
  });
});

describe("worthOpening", () => {
  it("opens an ordinary scan", () => {
    expect(worthOpening(8 * 1024 * 1024)).toBe(true);
  });

  it("leaves a huge scan alone until the reader has cached a page of it", () => {
    expect(worthOpening(COVER_PDF_MAX_BYTES + 1)).toBe(false);
  });

  it("takes an unknown size at face value", () => {
    expect(worthOpening(undefined)).toBe(true);
    expect(worthOpening(0)).toBe(true);
  });
});
