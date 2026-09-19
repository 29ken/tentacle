/**
 * What the sign-out purge keeps for a scan the account never took.
 *
 * The bytes were already spared (state/useImports `park`); this is about everything
 * else that hangs off the scan's hash — the page plan, the markings, the takes — which
 * the purge used to sweep regardless, so the scan came back as bare pages. Kept FOR the
 * account, not in place: the hash is shared by everyone who imports the same file, so
 * the plan and the take list are held under the account's name (library/scanHold) and
 * the next account's import of that file starts from nothing. The scope manager, the
 * imports store, the recordings store and the purge are the real ones, on an in-memory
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
  saveRecordingAudio: vi.fn(async () => undefined),
  loadRecordingAudio: vi.fn(async () => null),
}));

import { accountScope, scopeSuffix } from "../state/accountScope.ts";
import { parkedScans, useImports, type SavedImport } from "../state/useImports.ts";
import "./annot/markDoc.ts"; // registers the marks' clearAccount hook, as the boot graph does
import { notePending } from "./annot/markPending.ts";
import { markKeyFor as markKey } from "./annot/markScope.ts";
import { keptScans } from "./keptScans.ts";
import { keptTakeIds, libraryKeysToPurge, purgeLocalLibrary } from "./purgeLibrary.ts";
import { planFor, planKey } from "./reader/pagePlan.ts";
import { recordingsKey, useRecordings } from "./recordings.ts";
import { heldPlanKey, heldRecordingsKey } from "./scanHold.ts";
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
  useRecordings.setState({ scoreId: null, list: [] });
  audio.cleared = 0;
  audio.kept = null;
});

/** The takes the reader's panel would list for `id` right now — the real store, opened
 *  fresh, reading the real key. */
const takesShown = (id: string): string[] => {
  useRecordings.getState().open(id);
  return useRecordings.getState().list.map((r) => r.id);
};

describe("no account ever sees another's takes or plan", () => {
  // A scan's id is a hash of its bytes, so two students in one class who import the same
  // part share the id — and with it every device-global key that hangs off it. A kept
  // scan must not turn that into one student's practice audio in the other's panel.
  it("another account importing the same file starts with no takes and the default plan, and its own takes do not reach the first", async () => {
    // Anna: arranges S, records two takes; the upload never lands; signs out.
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("S")] });
    furnish("S", "anna");
    await signOut("anna", new Set());

    // Bob: signs in, imports the identical file, opens it. Nothing of Anna's shows.
    accountScope.switchTo("bob");
    useImports.setState({ list: [scan("S")] });
    expect(takesShown("S")).toEqual([]);
    expect(planFor("S", 2)).toBeNull();
    // Bob records a take of his own…
    const own = await useRecordings.getState().add(new Blob(["x"]), {
      title: "Take 1",
      durationS: 1,
      mime: "audio/mp4",
      page: 1,
      imported: false,
    });
    expect(useRecordings.getState().list.map((r) => r.id)).toEqual([own!.id]);
    // …his upload lands, and he signs out: his take goes with him, not to Anna.
    await signOut("bob", new Set(["S"]));
    expect(audio.kept).toEqual(["S-t1", "S-t2"]);
    expect(useRecordings.getState().scoreId).toBeNull();

    // Anna signs back in: her scan, her takes, her arrangement, her marks — and nothing of Bob's.
    accountScope.switchTo("anna");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["S"]);
    expect(takesShown("S")).toEqual(["S-t1", "S-t2"]);
    expect(planFor("S", 2)).toEqual([{ src: 2 }, { src: 1 }]);
    expect(has(markKey("anna", "S"))).toBe(true);
  });

  it("two accounts each keeping the same file each get back only their own takes and plan", async () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("S")] });
    furnish("S", "anna");
    await signOut("anna", new Set());

    // Bob's upload does not land either: his own arrangement and take are kept for HIM.
    accountScope.switchTo("bob");
    useImports.setState({ list: [scan("S")] });
    expect(takesShown("S")).toEqual([]);
    storage.setItem(planKey("S"), JSON.stringify({ pages: [{ src: 1 }, { src: 1 }], at: 2 }));
    storage.setItem(recordingsKey("S"), JSON.stringify([take("S-b1")]));
    await signOut("bob", new Set());
    expect([...audio.kept!].sort()).toEqual(["S-b1", "S-t1", "S-t2"]);

    accountScope.switchTo("anna");
    expect(takesShown("S")).toEqual(["S-t1", "S-t2"]);
    expect(planFor("S", 2)).toEqual([{ src: 2 }, { src: 1 }]);
    await signOut("anna", new Set()); // still unsent — kept again

    accountScope.switchTo("bob");
    expect(takesShown("S")).toEqual(["S-b1"]);
    expect(planFor("S", 2)).toEqual([{ src: 1 }, { src: 1 }]);
  });
});

describe("a scan the account never took survives sign-out whole", () => {
  it("keeps its page plan, its marks and its takes; an uploaded scan loses all three", async () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("kept"), scan("sent")] });
    furnish("kept", "anna");
    furnish("sent", "anna");

    await signOut("anna", new Set(["sent"]));

    // The un-uploaded scan: everything hangs together, under the account's own name —
    // nothing of it under the bare hash the next account's import would read.
    expect(has(heldPlanKey("anna", "kept"))).toBe(true);
    expect(has(heldRecordingsKey("anna", "kept"))).toBe(true);
    expect(has(planKey("kept"))).toBe(false);
    expect(has(recordingsKey("kept"))).toBe(false);
    expect(has(markKey("anna", "kept"))).toBe(true);
    expect(audio.kept).toEqual(["kept-t1", "kept-t2"]);
    expect(audio.cleared).toBe(0);
    expect(useImports.getState().list).toEqual([]);
    expect(parkedScans("anna").map((d) => d.id)).toEqual(["kept"]);
    // The uploaded one: the account has it, so the device holds nothing of it.
    expect(has(planKey("sent"))).toBe(false);
    expect(has(recordingsKey("sent"))).toBe(false);
    expect(has(heldPlanKey("anna", "sent"))).toBe(false);
    expect(has(heldRecordingsKey("anna", "sent"))).toBe(false);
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
    // Bob's marks, takes and plan for that hash would be his own; Anna's are not
    // readable under his name — or under the bare key his import would open.
    expect(has(markKey("bob", "kept"))).toBe(false);
    expect(has(markKey("anna", "kept"))).toBe(true);
    expect(takesShown("kept")).toEqual([]);
    expect(planFor("kept", 2)).toBeNull();
    accountScope.switchTo(null);

    accountScope.switchTo("anna");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["kept"]);
    expect(has(planKey("kept"))).toBe(true);
    expect(has(recordingsKey("kept"))).toBe(true);
    expect(has(markKey("anna", "kept"))).toBe(true);
    // …and the hold is spent: nothing left under the account's name to restore twice.
    expect(has(heldPlanKey("anna", "kept"))).toBe(false);
    expect(has(heldRecordingsKey("anna", "kept"))).toBe(false);
  });

  it("becomes purgeable again once the account has taken it", async () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("kept")] });
    furnish("kept", "anna");
    await signOut("anna", new Set());
    expect(has(heldPlanKey("anna", "kept"))).toBe(true);

    // Signed back in, the sweep sent it: the account holds it now.
    accountScope.switchTo("anna");
    expect(useImports.getState().list.map((d) => d.id)).toEqual(["kept"]);
    expect(has(planKey("kept"))).toBe(true);
    await signOut("anna", new Set(["kept"]));

    expect(parkedScans("anna")).toEqual([]);
    expect(has(planKey("kept"))).toBe(false);
    expect(has(recordingsKey("kept"))).toBe(false);
    expect(has(heldPlanKey("anna", "kept"))).toBe(false);
    expect(has(heldRecordingsKey("anna", "kept"))).toBe(false);
    expect(has(markKey("anna", "kept"))).toBe(false);
    expect(audio.cleared).toBe(1);
  });

  it("a held list or plan whose scan is no longer parked is an orphan, and the account's clearAccount hook drops it", () => {
    // The rows go with the account's other buckets when nothing holds the library (a
    // stranger's registration of the name being settled takes the same path); a copy
    // still under the name would then be unreadable, unrestorable, and nobody's.
    storage.setItem(heldRecordingsKey("anna", "gone"), JSON.stringify([take("g1")]));
    storage.setItem(heldPlanKey("anna", "gone"), JSON.stringify({ pages: [{ src: 2 }], at: 1 }));
    storage.setItem("tentacle.imports.held" + scopeSuffix("anna"), JSON.stringify([scan("still")]));
    storage.setItem(heldRecordingsKey("anna", "still"), JSON.stringify([take("s1")]));
    accountScope.holdLibrary("anna", "stamp");
    accountScope.clearAccount("anna");
    expect(has(heldRecordingsKey("anna", "gone"))).toBe(false);
    expect(has(heldPlanKey("anna", "gone"))).toBe(false);
    expect(has(heldRecordingsKey("anna", "still"))).toBe(true);
    // Without the hold the rows go too, and every held copy with them.
    accountScope.releaseLibrary("anna");
    accountScope.clearAccount("anna");
    expect(has(heldRecordingsKey("anna", "still"))).toBe(false);
  });

  it("a username change carries the held lists and plans to the new name", () => {
    accountScope.switchTo("anna");
    useImports.setState({ list: [scan("kept")] });
    furnish("kept", "anna");
    useImports.getState().park(new Set(["kept"]));
    accountScope.switchTo(null);
    accountScope.rename("anna", "annie");
    expect(has(heldRecordingsKey("anna", "kept"))).toBe(false);
    expect(has(heldRecordingsKey("annie", "kept"))).toBe(true);
    expect(has(heldPlanKey("annie", "kept"))).toBe(true);
    accountScope.switchTo("annie");
    expect(takesShown("kept")).toEqual(["kept-t1", "kept-t2"]);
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
  it("keptScans answers per owner for the held stores and as a union for the bytes", () => {
    storage.setItem("tentacle.imports.held" + scopeSuffix("anna"), JSON.stringify([scan("a")]));
    storage.setItem("tentacle.imports.held" + scopeSuffix("bob"), JSON.stringify([scan("b")]));
    const kept = keptScans();
    expect([...kept.ids].sort()).toEqual(["a", "b"]);
    expect([...kept.byOwner.keys()].sort()).toEqual(["anna", "bob"]);
    expect([...kept.byOwner.get("anna")!]).toEqual(["a"]);
    expect(kept.keeps("anna", "a")).toBe(true);
    expect(kept.keeps("anna", "b")).toBe(false);
    expect(kept.keeps("bob", "b")).toBe(true);
    expect(kept.keeps(null, "a")).toBe(false); // parking runs signed in
  });

  it("libraryKeysToPurge spares the owner's held plan, take list and marks only — never the bare hash keys", () => {
    const kept = {
      ids: new Set(["x"]),
      byOwner: new Map([["anna", new Set(["x"])]]),
      keeps: (o: string | null, s: string) => o === "anna" && s === "x",
    };
    const swept = libraryKeysToPurge(
      [
        heldPlanKey("anna", "x"),
        heldRecordingsKey("anna", "x"),
        markKey("anna", "x"),
        // The device's own keys for the kept hash: whoever holds the scan now, purged.
        planKey("x"),
        recordingsKey("x"),
        // Another account's copies on the same hash: not kept for anyone.
        heldPlanKey("bob", "x"),
        heldRecordingsKey("bob", "x"),
        markKey("bob", "x"),
        // …and the owner's own on a scan it did not park.
        heldRecordingsKey("anna", "y"),
        planKey("y"),
        recordingsKey("y"),
        markKey("anna", "y"),
        "tentacle.imports",
      ],
      () => false,
      kept,
    );
    expect(swept).toEqual([
      planKey("x"),
      recordingsKey("x"),
      heldPlanKey("bob", "x"),
      heldRecordingsKey("bob", "x"),
      markKey("bob", "x"),
      heldRecordingsKey("anna", "y"),
      planKey("y"),
      recordingsKey("y"),
      markKey("anna", "y"),
      "tentacle.imports",
    ]);
  });

  it("an unsynced mark on an uploaded scan is still spared by its own marker", () => {
    // The two protections stack: keptScans is about the scan, markPending about the
    // document, and neither may undo the other.
    notePending("anna", "sent");
    const swept = libraryKeysToPurge([markKey("anna", "sent")], (o, s) => o === "anna" && s === "sent");
    expect(swept).toEqual([]);
  });

  it("keptTakeIds reads the take ids out of each owner's held lists, never the device's", () => {
    storage.setItem(heldRecordingsKey("anna", "x"), JSON.stringify([take("t1"), take("t2")]));
    storage.setItem(heldRecordingsKey("bob", "x"), JSON.stringify([take("b1")]));
    storage.setItem(heldRecordingsKey("anna", "y"), "not json");
    // The current holder's takes on the same hash: purged with the rest, so not kept.
    storage.setItem(recordingsKey("x"), JSON.stringify([take("live")]));
    const byOwner = new Map([
      ["anna", new Set(["x", "y", "z"])],
      ["bob", new Set(["x"])],
    ]);
    expect(keptTakeIds({ byOwner }, (k) => storage.getItem(k))).toEqual(["t1", "t2", "b1"]);
  });
});
