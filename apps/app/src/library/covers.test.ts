import { describe, expect, it } from "vitest";
import {
  COVER_MAX_PX,
  COVER_PDF_MAX_BYTES,
  coverBox,
  coverFileKey,
  coverSourceFor,
  worthOpening,
} from "./covers.ts";
import type { LibraryDoc } from "./libraryDocs.ts";
import type { SavedImport } from "../state/useImports.ts";
import type { LibraryScore } from "../api/client.ts";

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

const score = (url: string | null): LibraryScore =>
  ({
    uid: "pdmx:1",
    source: "pdmx",
    ext_id: "1",
    title: "Sonata",
    composer: "Anon",
    instrument: "violin",
    musicxml_url: url,
    kind: "musicxml",
  }) as LibraryScore;

describe("coverSourceFor", () => {
  it("covers a PDF held on this device, keyed by its content hash and with no url", () => {
    expect(coverSourceFor(doc({ scan: scan("deadbeef") }))).toEqual({ id: "deadbeef" });
  });

  it("covers a MusicXML score from its file, which is also its identity", () => {
    const src = coverSourceFor(doc({ kind: "score", scan: undefined, score: score("https://x/y.xml") }));
    expect(src).toEqual({ id: "xml:https://x/y.xml", url: "https://x/y.xml" });
  });

  it("keeps score ids out of the scans' keyspace", () => {
    // A scan id is a bare hex hash; an unprefixed url could never collide, but the prefix is
    // what makes that a rule rather than a coincidence.
    const src = coverSourceFor(doc({ kind: "score", scan: undefined, score: score("deadbeef") }));
    expect(src?.id).toBe("xml:deadbeef");
  });

  it("has nothing to show for a piece whose file is on another device", () => {
    expect(coverSourceFor(doc({ elsewhere: true }))).toBeNull();
  });

  it("has nothing to show for a PDF document with no scan behind it", () => {
    expect(coverSourceFor(doc({ scan: undefined }))).toBeNull();
  });

  it("has nothing to show for a score with no MusicXML url", () => {
    expect(coverSourceFor(doc({ kind: "score", scan: undefined, score: score(null) }))).toBeNull();
  });
});

describe("coverFileKey", () => {
  it("leaves a scan's hex hash exactly as it is", () => {
    // Covers written before scores had any must keep working — the filename is the id.
    expect(coverFileKey("68f8fd9f874c7bb1")).toBe("68f8fd9f874c7bb1");
  });

  it("folds a url down to a legal filename", () => {
    expect(coverFileKey("xml:https://x/y.xml")).toMatch(/^xml_https_x_y_xml-[0-9a-f]{8}$/);
  });

  it("does not let two urls that fold the same share a file", () => {
    // The whole point: without the suffix these are one filename, i.e. one piece silently
    // wearing another piece's cover.
    expect(coverFileKey("xml:a/b")).not.toBe(coverFileKey("xml:a-b"));
  });

  it("is stable for the same id", () => {
    expect(coverFileKey("xml:https://x/y.xml")).toBe(coverFileKey("xml:https://x/y.xml"));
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
