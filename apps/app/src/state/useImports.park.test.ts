/**
 * Scans set aside at sign-out because the account never took their bytes.
 *
 * The import list is device-global, so a scan that stays in it is the next person's
 * tile; a scan the purge erases is gone for good. Parking is the third way: out of the
 * list, under the account's own name, bytes spared — and back in the list the moment
 * that account's scope is active again. The scope manager underneath is the real one,
 * on an in-memory localStorage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
// The purge that answering "no" runs, reduced to the two things this file cares about:
// what it found spared at the moment it ran, and that it empties the live list the way
// the real one does (library/purgeLibrary) — so an unpark that came too early or too
// late shows up here as a lost scan.
const purge = vi.hoisted(() => ({ spared: [] as string[][], settle: null as null | (() => void) }));
vi.mock("../library/purgeLibrary.ts", () => ({
  purgeLocalLibrary: vi.fn(async () => {
    await new Promise<void>((resolve) => (purge.settle = resolve));
    purge.spared.push([...allParkedScanIds()].sort());
    useImports.setState({ list: [] });
  }),
}));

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

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => {
  storage.clear();
  accountScope.switchTo(null);
  accountScope.resolveClaim(false);
  useImports.setState({ list: [] });
  purge.spared = [];
  purge.settle = null;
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
    // b is the device's pile, and signing in asks about it; a is not in the question
    // (see below) and comes back with the answer.
    accountScope.switchTo("ken");
    accountScope.resolveClaim(true);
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

describe("the parked rows wait for the anonymous claim to be answered", () => {
  // switchTo reloads every store and THEN asks whether the anonymous pile is this
  // account's — counting what the imports store lists. Rows unparked before that count
  // were offered to the account as somebody else's scans, and "no" purged them.
  const parkThenSignOut = () => {
    accountScope.switchTo("ken");
    useImports.setState({ list: [scan("a")] });
    useImports.getState().park(new Set(["a"]));
    accountScope.switchTo(null);
  };

  it("are not the anonymous pile: a sign-in with nothing else on the device asks nothing", () => {
    parkThenSignOut();
    accountScope.switchTo("ken");
    expect(accountScope.pendingClaim()).toBeNull();
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["a"]);
    expect(storage.getItem(HELD + scopeSuffix("ken"))).toBeNull();
  });

  it("are not counted in the question when there IS an anonymous pile", () => {
    parkThenSignOut();
    useImports.setState({ list: [scan("b")] }); // imported while signed out
    storage.setItem("tentacle.imports", JSON.stringify([scan("b")]));
    accountScope.switchTo("ken");
    expect(accountScope.pendingClaim()).toEqual({ minutes: 0, takes: 0, marked: 0, scans: 1 });
    // …and are not on the shelf yet either: the list is still the pile under question.
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["b"]);
    expect(parkedScans("ken").map((d) => d.id)).toEqual(["a"]);
  });

  it("rejoin the list when the pile is claimed", () => {
    parkThenSignOut();
    storage.setItem("tentacle.imports", JSON.stringify([scan("b")]));
    useImports.setState({ list: [scan("b")] });
    accountScope.switchTo("ken");
    accountScope.resolveClaim(true);
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["a", "b"]);
    expect(storage.getItem(HELD + scopeSuffix("ken"))).toBeNull();
  });

  it("survive the pile being disowned: the purge spares them, and they rejoin after it", async () => {
    parkThenSignOut();
    storage.setItem("tentacle.imports", JSON.stringify([scan("b")]));
    useImports.setState({ list: [scan("b")] });
    accountScope.switchTo("ken");
    accountScope.resolveClaim(false);
    // The disowned pile leaves the list at once (the shelf sync wakes in the same tick).
    expect(useImports.getState().list).toEqual([]);
    await tick();
    purge.settle!();
    await tick();
    expect(purge.spared).toEqual([["a"]]);
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["a"]);
    expect(JSON.parse(storage.getItem("tentacle.imports")!).map((d: SavedImport) => d.id)).toEqual(["a"]);
    expect(storage.getItem(HELD + scopeSuffix("ken"))).toBeNull();
  });

  it("rejoin at once on a switch from another account, where no question is asked", () => {
    parkThenSignOut();
    accountScope.switchTo("gus");
    expect(useImports.getState().list).toEqual([]);
    accountScope.switchTo("ken");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["a"]);
  });
});

describe("the bytes are one file per hash, shared with every account that has the scan parked", () => {
  // A scan's id is a hash of its bytes, and its file is pinned once under that id whoever
  // imports it. Deleting the file when one account removes its row would destroy the only
  // un-uploaded copy another account had set aside. The web tier is faked here (Cache
  // Storage in a Map) so the file's presence is something this test can see.
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const bucket = {
    put: async (key: string, res: Response) => void files.set(key, new Uint8Array(await res.arrayBuffer())),
    match: async (key: string) => {
      const b = files.get(key);
      return b ? new Response(b) : undefined;
    },
    delete: async (key: string) => files.delete(key),
    keys: async () => [...files.keys()].map((k) => ({ url: `https://tentacle/${k}` })),
  };
  const meta = (id: string) => {
    const { addedAt: _at, ...rest } = scan(id);
    return rest;
  };
  const bytes = (...b: number[]) => btoa(String.fromCharCode(...b));

  beforeEach(() => {
    files.clear();
    vi.stubGlobal("caches", { open: async () => bucket });
    vi.stubGlobal("navigator", {}); // node 20 has none; the store asks it to persist
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the file while another account has the scan parked, and lets it go with the last holder", async () => {
    // Anna imports S; her upload never lands; she signs out with S parked.
    accountScope.switchTo("anna");
    expect(await useImports.getState().add(meta("S"), bytes(1, 2, 3))).not.toBeNull();
    expect(files.has("S")).toBe(true);
    useImports.getState().park(new Set(["S"]));
    accountScope.switchTo(null);

    // Bob signs in, imports the identical file (same hash — one file), then throws it away.
    accountScope.switchTo("bob");
    expect(await useImports.getState().add(meta("S"), bytes(1, 2, 3))).not.toBeNull();
    await useImports.getState().remove("S");
    expect(useImports.getState().list).toEqual([]);
    accountScope.switchTo(null);

    // Anna signs back in: S is listed, and it opens — the bytes are still there.
    accountScope.switchTo("anna");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["S"]);
    expect(await useImports.getState().readBytes("S")).toEqual(new Uint8Array([1, 2, 3]));

    // Nobody else holds it now: Anna removing it takes the file with it, as before.
    await useImports.getState().remove("S");
    expect(files.has("S")).toBe(false);
    expect(await useImports.getState().readBytes("S")).toBeNull();
  });

  it("does not rewrite a parked scan's file on a re-import, so a failed write cannot take it", async () => {
    accountScope.switchTo("anna");
    expect(await useImports.getState().add(meta("S"), bytes(1, 2, 3))).not.toBeNull();
    useImports.getState().park(new Set(["S"]));
    accountScope.switchTo(null);
    accountScope.switchTo("bob");
    const put = vi.spyOn(bucket, "put");
    expect(await useImports.getState().add(meta("S"), bytes(1, 2, 3))).not.toBeNull();
    expect(put).not.toHaveBeenCalled();
    expect(await useImports.getState().readBytes("S")).toEqual(new Uint8Array([1, 2, 3]));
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
