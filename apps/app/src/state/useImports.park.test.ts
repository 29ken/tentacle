/**
 * Scans set aside at sign-out because the account never took their bytes.
 *
 * The import list is device-global, so a scan that stays in it is the next person's
 * tile; a scan the purge erases is gone for good. Parking is the third way: out of the
 * list, under the account's own name, bytes spared — and back in the list the moment
 * that account's scope is active again. The scope manager underneath is the real one,
 * on an in-memory localStorage.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { storage } = vi.hoisted(() => {
  const m = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
    dump: () => Object.fromEntries(m),
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return { storage };
});
vi.mock("../library/shelf/shelfPieces.ts", () => ({ notePiece: vi.fn() }));

import { accountScope, scopeSuffix } from "./accountScope.ts";
import {
  allParkedScanIds,
  parkedScans,
  pinnedToPurge,
  splitParked,
  unparkInto,
  useImports,
  type SavedImport,
} from "./useImports.ts";

const scan = (id: string): SavedImport => ({
  id,
  kind: "pdf",
  title: id,
  source: "file",
  byteSize: 1,
  pageCount: 1,
  intrinsicW: 100,
  intrinsicH: 141,
  addedAt: 0,
});

const HELD = "tentacle.imports.held";

beforeEach(() => {
  storage.clear();
  accountScope.switchTo(null);
  useImports.setState({ list: [] });
});

describe("park", () => {
  it("moves the named rows out of the device's list and under the account's scope", () => {
    accountScope.switchTo("ken");
    useImports.setState({ list: [scan("a"), scan("b"), scan("c")] });
    useImports.getState().park(new Set(["a", "c"]));
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["b"]);
    expect(JSON.parse(storage.getItem("tentacle.imports")!)).toHaveLength(1);
    expect(parkedScans("ken").map((d) => d.id)).toEqual(["a", "c"]);
    // …and nowhere the next person could see them.
    expect(storage.getItem(HELD)).toBeNull();
    expect(parkedScans("gus")).toEqual([]);
  });

  it("does nothing when none of the named scans are listed", () => {
    accountScope.switchTo("ken");
    useImports.setState({ list: [scan("a")] });
    useImports.getState().park(new Set(["zzz"]));
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["a"]);
    expect(storage.getItem(HELD + scopeSuffix("ken"))).toBeNull();
  });

  it("keeps what an earlier sign-out parked under the same name", () => {
    accountScope.switchTo("ken");
    storage.setItem(HELD + scopeSuffix("ken"), JSON.stringify([scan("old")]));
    useImports.setState({ list: [scan("new")] });
    useImports.getState().park(new Set(["new"]));
    expect(parkedScans("ken").map((d) => d.id)).toEqual(["new", "old"]);
  });
});

describe("the parked rows return when the account's scope is active again", () => {
  it("rejoins the list on switchTo, and the held copy is spent", () => {
    accountScope.switchTo("ken");
    useImports.setState({ list: [scan("a"), scan("b")] });
    useImports.getState().park(new Set(["a"]));
    accountScope.switchTo(null);
    // The anonymous device does not list it.
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["b"]);
    accountScope.switchTo("ken");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["a", "b"]);
    expect(storage.getItem(HELD + scopeSuffix("ken"))).toBeNull();
    expect(JSON.parse(storage.getItem("tentacle.imports")!).map((d: SavedImport) => d.id)).toEqual(["a", "b"]);
  });

  it("does not hand another account's parked scans to whoever signs in", () => {
    accountScope.switchTo("ken");
    useImports.setState({ list: [scan("a")] });
    useImports.getState().park(new Set(["a"]));
    accountScope.switchTo(null);
    accountScope.switchTo("gus");
    expect(useImports.getState().list).toEqual([]);
    expect(parkedScans("ken").map((d) => d.id)).toEqual(["a"]);
  });
});

describe("what the purge must spare", () => {
  it("is every account's parked scans, since the folder is shared", () => {
    storage.setItem(HELD + scopeSuffix("ken"), JSON.stringify([scan("a")]));
    storage.setItem(HELD + scopeSuffix("gus"), JSON.stringify([scan("b"), scan("c")]));
    storage.setItem("tentacle.imports", JSON.stringify([scan("d")]));
    expect([...allParkedScanIds()].sort()).toEqual(["a", "b", "c"]);
  });

  it("is nothing when nothing is parked", () => {
    expect(allParkedScanIds().size).toBe(0);
  });
});

describe("pinnedToPurge", () => {
  it("spares the kept ids on both tiers: file names on native, bare keys on the web", () => {
    const keep = new Set(["a", "c"]);
    expect(pinnedToPurge(["a.pdf", "b.pdf", "c.pdf"], keep)).toEqual(["b.pdf"]);
    expect(pinnedToPurge(["a", "b", "c"], keep)).toEqual(["b"]);
  });
});

describe("the pure halves", () => {
  it("splitParked keeps list order on both sides", () => {
    const { parked, rest } = splitParked([scan("a"), scan("b"), scan("c")], new Set(["c", "a"]));
    expect(parked.map((d) => d.id)).toEqual(["a", "c"]);
    expect(rest.map((d) => d.id)).toEqual(["b"]);
  });

  it("unparkInto puts the parked rows first and lets a live re-import of the same scan win", () => {
    const live = { ...scan("a"), title: "re-imported" };
    const out = unparkInto([live, scan("b")], [scan("a"), scan("z")]);
    expect(out.map((d) => d.id)).toEqual(["z", "a", "b"]);
    expect(out.find((d) => d.id === "a")?.title).toBe("re-imported");
  });
});
