import { beforeEach, describe, expect, it, vi } from "vitest";

// The shelf manifest is the account's copy of the piece list; the assertions below
// are about what this store TELLS it, not about how it stores that.
vi.mock("../library/shelf/shelfPieces.ts", () => ({ notePiece: vi.fn() }));

import { notePiece } from "../library/shelf/shelfPieces.ts";
import { base64FromBytes, bytesFromBase64, hashBytes, useImports, type SavedImport } from "./useImports.ts";

const ascii = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

const scan = (id: string, title: string): SavedImport => ({
  id,
  kind: "pdf",
  title,
  source: "file",
  byteSize: 1,
  pageCount: 1,
  intrinsicW: 100,
  intrinsicH: 141,
  addedAt: 0,
});

describe("base64 round-trip", () => {
  it("survives arbitrary bytes, including a large buffer past the chunk size", () => {
    const big = new Uint8Array(0x8000 * 2 + 123);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 0xff;
    expect(Array.from(bytesFromBase64(base64FromBytes(big)))).toEqual(Array.from(big));
  });

  it("encodes a known value", () => {
    expect(base64FromBytes(ascii("%PDF"))).toBe("JVBERg==");
    expect(Array.from(bytesFromBase64("JVBERg=="))).toEqual(Array.from(ascii("%PDF")));
  });
});

describe("hashBytes", () => {
  it("is deterministic for the same bytes and differs for different bytes", async () => {
    const a = ascii("one and the same PDF scan");
    const b = ascii("one and the same PDF scan");
    const c = ascii("a different scan entirely");
    expect(await hashBytes(a)).toBe(await hashBytes(b));
    expect(await hashBytes(a)).not.toBe(await hashBytes(c));
  });

  it("produces a hex string", async () => {
    expect(await hashBytes(ascii("x"))).toMatch(/^[0-9a-f]+$/);
  });
});

describe("rename", () => {
  it("renames the matching scan and trims surrounding whitespace", () => {
    useImports.setState({ list: [scan("a", "Old"), scan("b", "Other")] });
    useImports.getState().rename("a", "  New Name  ");
    const list = useImports.getState().list;
    expect(list.find((d) => d.id === "a")?.title).toBe("New Name");
    expect(list.find((d) => d.id === "b")?.title).toBe("Other"); // untouched
  });

  it("ignores a blank name so a scan can't lose its title", () => {
    useImports.setState({ list: [scan("a", "Keep")] });
    const before = useImports.getState().list;
    useImports.getState().rename("a", "   ");
    expect(useImports.getState().list).toBe(before); // same reference — no re-render
    expect(useImports.getState().list[0].title).toBe("Keep");
  });

  it("is a no-op (stable reference) for a missing id or an unchanged name", () => {
    useImports.setState({ list: [scan("a", "Same")] });
    const before = useImports.getState().list;
    useImports.getState().rename("nope", "Whatever");
    useImports.getState().rename("a", "Same");
    expect(useImports.getState().list).toBe(before);
  });
});

/**
 * Whether an edit to a saved scan ever reaches the ACCOUNT.
 *
 * The shelf manifest (library/shelf) is what another device lists a piece from and
 * names its tile after, and nothing else refreshes it: notePiece fires on add and
 * on pullScan, and the backfill runs once per account. So an edit that skips it is
 * permanent — the iPad's tile keeps the imported filename for ever, and tapping it
 * downloads the pages and files the local row under that name, losing the typed
 * one on the phone too.
 */
describe("edits reaching the account shelf", () => {
  beforeEach(() => vi.mocked(notePiece).mockClear());

  it("re-notes the piece when a scan is renamed, with a fresh stamp", () => {
    useImports.setState({ list: [scan("a", "IMSLP123456-PMLP54321-Violin_I")] });
    const before = Date.now();
    useImports.getState().rename("a", "Bruch — recital");

    expect(notePiece).toHaveBeenCalledTimes(1);
    const [piece, at] = vi.mocked(notePiece).mock.calls[0];
    expect(piece).toMatchObject({ key: "scan:a", kind: "pdf", title: "Bruch — recital" });
    // Stamped now, not with the import's addedAt (0 here): the manifest merges
    // last-writer-wins by stamp, so a rename carrying the original stamp would
    // lose to the very entry it is meant to replace.
    expect(at ?? Date.now()).toBeGreaterThanOrEqual(before);
  });

  it("re-notes the piece when a page arrangement changes the count", () => {
    useImports.setState({ list: [scan("a", "Bruch")] });
    useImports.getState().setPageCount("a", 10);

    expect(notePiece).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notePiece).mock.calls[0][0]).toMatchObject({
      key: "scan:a",
      scan: { pageCount: 10 },
    });
  });

  it("says nothing to the account when nothing changed", () => {
    useImports.setState({ list: [scan("a", "Same")] });
    useImports.getState().rename("a", "Same");
    useImports.getState().rename("a", "   ");
    useImports.getState().setPageCount("a", 1);
    useImports.getState().setPageCount("nope", 4);
    expect(notePiece).not.toHaveBeenCalled();
  });
});
