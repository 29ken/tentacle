/**
 * What the sign-out purge keeps for a scan the account never took.
 *
 * The bytes were already spared (state/useImports `park`); this is about everything
 * else that hangs off the scan's hash — the page plan, the markings, the takes — which
 * the purge used to sweep regardless, so the scan came back as bare pages. The scope
 * manager, the imports store and the purge are the real ones, on an in-memory
 * localStorage; the Capacitor and IndexedDB tiers fail soft in node, as they do on a
 * device with storage off.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { storage } = vi.hoisted(() => {
  const m = new Map<string, string>();
  const api = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
  // A real Storage lists its entries as own enumerable properties, and both sweeps under
  // test walk `Object.keys(localStorage)` — so the stub has to as well, or the purge
  // finds nothing to purge and every "was swept" assertion is vacuous.
  const storage = new Proxy(api, {
    ownKeys: () => [...m.keys()],
    getOwnPropertyDescriptor: (_t, k) =>
      typeof k === "string" && m.has(k) ? { enumerable: true, configurable: true, value: m.get(k) } : undefined,
    get: (t, k) => (k in t ? (t as Record<PropertyKey, unknown>)[k] : typeof k === "string" ? m.get(k) : undefined),
  }) as typeof api;
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return { storage };
});
vi.mock("./shelf/shelfPieces.ts", () => ({ notePiece: vi.fn() }));
// The purge lazily imports the score reader to drop its caches; that is OSMD, seconds of
// module loading, and nothing this file is about.
vi.mock("../omr/ScoreView.tsx", () => ({ clearScoreCaches: vi.fn() }));
// The audio prune is IndexedDB, which node has none of: record what the purge asked
// for instead, so "the kept scan's takes stay playable" is something this file can see.
const audio = vi.hoisted(() => ({ cleared: 0, kept: null as string[] | null }));
vi.mock("./recordingAudio.ts", () => ({
  clearAllRecordingAudio: vi.fn(async () => void audio.cleared++),
  pruneRecordingAudio: vi.fn(async (ids: string[]) => void (audio.kept = ids)),
  deleteRecordingAudio: vi.fn(async () => undefined),
}));

import { accountScope, scopeSuffix } from "../state/accountScope.ts";
import { parkedScans, useImports, type SavedImport } from "../state/useImports.ts";
import "./annot/markDoc.ts"; // registers the marks' clearAccount hook, as the boot graph does
import { notePending } from "./annot/markPending.ts";
import { markKeyFor as markKey } from "./annot/markScope.ts";
import { keptScans } from "./keptScans.ts";
import { keptTakeIds, libraryKeysToPurge, purgeLocalLibrary } from "./purgeLibrary.ts";
import { planKey } from "./reader/pagePlan.ts";
import { recordingsKey } from "./recordings.ts";
import { unsentScans } from "./shelf/scanSync.ts";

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

let stamp = 100;
const take = (id: string) => ({ id, title: id, createdAt: stamp--, durationS: 1, mime: "audio/mp4", page: 1, imported: false });

/** Give `id` everything a played scan accumulates on the device, owned by `owner`. */
const furnish = (id: string, owner: string) => {
  storage.setItem(planKey(id), JSON.stringify({ pages: [{ src: 2 }, { src: 1 }], at: 1 }));
  storage.setItem(recordingsKey(id), JSON.stringify([take(`${id}-t1`), take(`${id}-t2`)]));
  storage.setItem(markKey(owner, id), JSON.stringify({ scoreId: id, marks: [{ id: "m1" }], rev: 3 }));
};

const has = (key: string) => storage.getItem(key) !== null;

/**
 * The sign-out, as useCommunityAuth runs it: park what the account is not known to hold,
 * hold the library for it, leave the scope, clear the account, purge the device.
 */
const signOut = async (username: string, accountHolds: ReadonlySet<string>) => {
  const imports = useImports.getState();
  imports.park(unsentScans(imports.list, accountHolds));
  if (parkedScans(username).length) accountScope.holdLibrary(username, "stamp");
  accountScope.switchTo(null);
  accountScope.clearAccount(username);
  await purgeLocalLibrary();
};

beforeEach(() => {
  storage.clear();
  accountScope.switchTo(null);
  accountScope.resolveClaim(false);
  useImports.setState({ list: [] });
  audio.cleared = 0;
  audio.kept = null;
});

describe("a scan the account never took survives sign-out whole", () => {
  it("keeps its page plan, its marks and its takes; an uploaded scan loses all three", async () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("kept"), scan("sent")] });
    furnish("kept", "anna");
    furnish("sent", "anna");

    await signOut("anna", new Set(["sent"]));

    // The un-uploaded scan: everything hangs together, invisible to the device's list.
    expect(has(planKey("kept"))).toBe(true);
    expect(has(recordingsKey("kept"))).toBe(true);
    expect(has(markKey("anna", "kept"))).toBe(true);
    expect(audio.kept).toEqual(["kept-t1", "kept-t2"]);
    expect(audio.cleared).toBe(0);
    expect(useImports.getState().list).toEqual([]);
    expect(parkedScans("anna").map((d) => d.id)).toEqual(["kept"]);
    // The uploaded one: the account has it, so the device holds nothing of it.
    expect(has(planKey("sent"))).toBe(false);
    expect(has(recordingsKey("sent"))).toBe(false);
    expect(has(markKey("anna", "sent"))).toBe(false);
  });

  it("with nothing kept, the audio store is cleared outright as before", async () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("sent")] });
    furnish("sent", "anna");
    await signOut("anna", new Set(["sent"]));
    expect(audio.cleared).toBe(1);
    expect(audio.kept).toBeNull();
  });

  it("is hidden from another account and back for its own", async () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("kept")] });
    furnish("kept", "anna");
    await signOut("anna", new Set());

    accountScope.switchTo("bob");
    expect(useImports.getState().list).toEqual([]);
    // Bob's marks for that hash would be his own; Anna's are not readable under his name.
    expect(has(markKey("bob", "kept"))).toBe(false);
    expect(has(markKey("anna", "kept"))).toBe(true);
    accountScope.switchTo(null);

    accountScope.switchTo("anna");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["kept"]);
    expect(has(planKey("kept"))).toBe(true);
    expect(has(recordingsKey("kept"))).toBe(true);
    expect(has(markKey("anna", "kept"))).toBe(true);
  });

  it("becomes purgeable again once the account has taken it", async () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("kept")] });
    furnish("kept", "anna");
    await signOut("anna", new Set());
    expect(has(planKey("kept"))).toBe(true);

    // Signed back in, the sweep sent it: the account holds it now.
    accountScope.switchTo("anna");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["kept"]);
    await signOut("anna", new Set(["kept"]));

    expect(parkedScans("anna")).toEqual([]);
    expect(has(planKey("kept"))).toBe(false);
    expect(has(recordingsKey("kept"))).toBe(false);
    expect(has(markKey("anna", "kept"))).toBe(false);
    expect(audio.cleared).toBe(1);
  });

  it("the account's clearAccount hook spares the kept scan's marks even before the purge runs", () => {
    // clearAccount runs FIRST in the sign-out, through markDoc's hook; if it swept the
    // kept scan's marks the purge's own care would arrive too late.
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("kept"), scan("sent")] });
    furnish("kept", "anna");
    furnish("sent", "anna");
    useImports.getState().park(new Set(["kept"]));
    accountScope.holdLibrary("anna", "stamp");
    accountScope.switchTo(null);
    accountScope.clearAccount("anna");
    expect(has(markKey("anna", "kept"))).toBe(true);
    expect(has(markKey("anna", "sent"))).toBe(false);
  });
});

describe("the pure rules", () => {
  it("keptScans answers per owner for marks and as a union for hash-keyed stores", () => {
    storage.setItem("tentacle.imports.held" + scopeSuffix("anna"), JSON.stringify([scan("a")]));
    storage.setItem("tentacle.imports.held" + scopeSuffix("bob"), JSON.stringify([scan("b")]));
    const kept = keptScans();
    expect([...kept.ids].sort()).toEqual(["a", "b"]);
    expect(kept.keeps("anna", "a")).toBe(true);
    expect(kept.keeps("anna", "b")).toBe(false);
    expect(kept.keeps("bob", "b")).toBe(true);
    expect(kept.keeps(null, "a")).toBe(false); // parking runs signed in
  });

  it("libraryKeysToPurge spares the kept scan's plan, take list and owner's marks only", () => {
    const kept = { ids: new Set(["x"]), keeps: (o: string | null, s: string) => o === "anna" && s === "x" };
    const swept = libraryKeysToPurge(
      [
        planKey("x"),
        recordingsKey("x"),
        markKey("anna", "x"),
        markKey("bob", "x"),
        planKey("y"),
        recordingsKey("y"),
        markKey("anna", "y"),
        "tentacle.imports",
      ],
      () => false,
      kept,
    );
    expect(swept).toEqual([markKey("bob", "x"), planKey("y"), recordingsKey("y"), markKey("anna", "y"), "tentacle.imports"]);
  });

  it("an unsynced mark on an uploaded scan is still spared by its own marker", () => {
    // The two protections stack: keptScans is about the scan, markPending about the
    // document, and neither may undo the other.
    notePending("anna", "sent");
    const swept = libraryKeysToPurge([markKey("anna", "sent")], (o, s) => o === "anna" && s === "sent");
    expect(swept).toEqual([]);
  });

  it("keptTakeIds reads the take ids out of the kept scans' lists", () => {
    storage.setItem(recordingsKey("x"), JSON.stringify([take("t1"), take("t2")]));
    storage.setItem(recordingsKey("y"), "not json");
    expect(keptTakeIds(new Set(["x", "y", "z"]), (k) => storage.getItem(k))).toEqual(["t1", "t2"]);
  });
});
