import { describe, expect, it } from "vitest";
import { mergeLibraryDocs, pieceKey } from "./libraryDocs.ts";
import type { LibraryScore } from "../api/client.ts";
import type { RepertoireItem } from "../api/community.ts";
import type { DownloadedPiece } from "../state/useDownloads.ts";
import type { SavedImport } from "../state/useImports.ts";
import { sheetUrl, type SavedSheet } from "./generatedSheets.ts";
import { sheetId, type FundamentalsSheet } from "../scales/sheet.ts";

const scan = (id: string, title: string, addedAt: number): SavedImport => ({
  id,
  kind: "pdf",
  title,
  source: "file",
  byteSize: 1,
  pageCount: 1,
  intrinsicW: 100,
  intrinsicH: 100,
  addedAt,
});

const imported = (ext: string, title: string): LibraryScore => ({
  uid: `user:${ext}`,
  source: "user",
  ext_id: ext,
  title,
  musicxml_url: `/library/${ext}.musicxml`,
  kind: "musicxml",
});

const rep = (id: number, source: string, ext: string, title: string, createdAt: string): RepertoireItem => ({
  id,
  source,
  ext_id: ext,
  title,
  composer: "Composer",
  instrument: "Violin",
  kind: "musicxml",
  musicxml_url: `/library/${ext}.musicxml`,
  created_at: createdAt,
});

const dl = (source: string, ext: string, title: string): DownloadedPiece => ({
  source,
  ext_id: ext,
  uid: `${source}:${ext}`,
  title,
  musicxml_url: `/library/${ext}.musicxml`,
});

describe("mergeLibraryDocs", () => {
  it("aggregates every store into one list", () => {
    const docs = mergeLibraryDocs({
      scans: [scan("h1", "My Scan", 10)],
      imports: [imported("i1", "My Import")],
      repertoire: [rep(1, "pdmx", "r1", "Saved Piece", "2026-07-20T00:00:00Z")],
      downloads: [dl("thesession", "d1", "Offline Reel")],
    });
    expect(docs.map((d) => d.title).sort()).toEqual(["My Import", "My Scan", "Offline Reel", "Saved Piece"]);
    expect(docs.find((d) => d.title === "My Scan")?.kind).toBe("pdf");
    expect(docs.find((d) => d.title === "My Import")?.kind).toBe("score");
  });

  it("dedupes a piece that is both starred and downloaded, keeping the repertoire origin + marking offline", () => {
    const docs = mergeLibraryDocs({
      scans: [],
      imports: [],
      repertoire: [rep(7, "pdmx", "x9", "Sonata", "2026-07-01T00:00:00Z")],
      downloads: [dl("pdmx", "x9", "Sonata")],
    });
    const same = docs.filter((d) => d.key === pieceKey("pdmx", "x9"));
    expect(same).toHaveLength(1);
    expect(same[0].origin).toBe("repertoire");
    expect(same[0].repertoireId).toBe(7);
    expect(same[0].offline).toBe(true);
  });

  it("lets repertoire override an import of the same identity (so it stays removable)", () => {
    const docs = mergeLibraryDocs({
      scans: [],
      imports: [imported("u2", "My Upload")],
      repertoire: [rep(3, "user", "u2", "My Upload", "2026-06-01T00:00:00Z")],
      downloads: [],
    });
    expect(docs).toHaveLength(1);
    expect(docs[0].origin).toBe("repertoire");
    expect(docs[0].repertoireId).toBe(3);
  });

  it("keeps a download-only piece as its own offline document", () => {
    const docs = mergeLibraryDocs({
      scans: [],
      imports: [],
      repertoire: [],
      downloads: [dl("thesession", "only", "Just Offline")],
    });
    expect(docs).toHaveLength(1);
    expect(docs[0].origin).toBe("download");
    expect(docs[0].offline).toBe(true);
    expect(docs[0].score?.musicxml_url).toBe("/library/only.musicxml");
  });

  it("shows the name the player gave a piece, on the doc and on the score it opens", () => {
    const key = pieceKey("pdmx", "x9");
    const source = rep(7, "pdmx", "x9", "Sonata No. 2 in A minor", "2026-07-01T00:00:00Z");
    const docs = mergeLibraryDocs({
      scans: [],
      imports: [],
      repertoire: [source],
      downloads: [],
      titles: { [key]: "  Recital piece  " },
    });
    expect(docs[0].title).toBe("Recital piece");
    // The detail hub opens doc.score, so the name has to travel with it…
    expect(docs[0].score?.title).toBe("Recital piece");
    // …but the row the merge was handed is never rewritten — un-name it and it's back.
    expect(source.title).toBe("Sonata No. 2 in A minor");
    expect(
      mergeLibraryDocs({ scans: [], imports: [], repertoire: [source], downloads: [], titles: {} })[0].title,
    ).toBe("Sonata No. 2 in A minor");
  });

  it("ignores a blank or unknown-key name", () => {
    const docs = mergeLibraryDocs({
      scans: [scan("h1", "My Scan", 10)],
      imports: [],
      repertoire: [],
      downloads: [],
      titles: { "scan:h1": "   ", "piece:gone:1": "Ghost" },
    });
    expect(docs.map((d) => d.title)).toEqual(["My Scan"]);
  });

  it("sorts newest first by timestamp (scans by addedAt, repertoire by created_at, same epoch-ms scale)", () => {
    const docs = mergeLibraryDocs({
      scans: [
        scan("old", "Old Scan", Date.parse("2026-01-01T00:00:00Z")),
        scan("new", "New Scan", Date.parse("2026-07-20T00:00:00Z")),
      ],
      imports: [],
      repertoire: [rep(1, "pdmx", "r", "Recent Save", "2026-07-19T00:00:00Z")],
      downloads: [],
    });
    // Newest first: New Scan (Jul 20) > Recent Save (Jul 19) > Old Scan (Jan 1).
    expect(docs.map((d) => d.title)).toEqual(["New Scan", "Recent Save", "Old Scan"]);
  });
});

// --- generated fundamentals sheets ---------------------------------------------

const fundamentals = (title: string, rootName = "A"): FundamentalsSheet => ({
  title,
  bpm: 80,
  instrumentId: "violin",
  exercises: [
    { family: "scales", rootName, typeId: "ionian", octaves: 1, startOctave: 4, direction: "up" },
  ],
});

const generatedSheet = (title: string, addedAt: number, rootName = "A"): SavedSheet => {
  const sheet = fundamentals(title, rootName);
  return { id: sheetId(sheet), sheet, addedAt };
};

describe("mergeLibraryDocs — generated sheets", () => {
  const empty = { scans: [], imports: [], repertoire: [], downloads: [] };

  it("lists a generated sheet as a score document", () => {
    const g = generatedSheet("A Major", 500);
    const [doc] = mergeLibraryDocs({ ...empty, generated: [g] });
    expect(doc.kind).toBe("score");
    expect(doc.origin).toBe("generated");
    expect(doc.title).toBe("A Major");
    expect(doc.key).toBe(`sheet:${g.id}`);
  });

  it("points the document at a local URL, never the API", () => {
    const g = generatedSheet("A Major", 500);
    const [doc] = mergeLibraryDocs({ ...empty, generated: [g] });
    // `.invalid` is reserved and cannot resolve — the reader must find this in the pin.
    expect(doc.score?.musicxml_url).toBe(sheetUrl(g.id));
    expect(doc.score?.musicxml_url).toContain(".invalid/");
    expect(doc.score?.source).toBe("generated");
  });

  it("carries the spec, so the reader can sound it without a server", () => {
    const g = generatedSheet("A Major", 500);
    const [doc] = mergeLibraryDocs({ ...empty, generated: [g] });
    expect(doc.sheet?.exercises).toHaveLength(1);
  });

  it("sorts in with everything else, newest first", () => {
    const docs = mergeLibraryDocs({
      ...empty,
      scans: [scan("s1", "An old scan", 100)],
      generated: [generatedSheet("A newer sheet", 900)],
    });
    expect(docs.map((d) => d.title)).toEqual(["A newer sheet", "An old scan"]);
  });

  it("keeps two different sheets apart and never dedups them against a server piece", () => {
    const docs = mergeLibraryDocs({
      ...empty,
      generated: [generatedSheet("A", 2, "A"), generatedSheet("G", 1, "G")],
      imports: [imported("x", "An upload")],
    });
    expect(docs).toHaveLength(3);
    expect(new Set(docs.map((d) => d.key)).size).toBe(3);
  });

  it("is absent when the caller passes none", () => {
    expect(mergeLibraryDocs(empty)).toHaveLength(0);
  });
});
