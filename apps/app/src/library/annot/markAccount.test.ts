/**
 * The live store against the account lane: what the reader sees while the account's copy
 * arrives, and what undo, a switch of score, a rename and a claim do to it.
 *
 * markSync.test.ts drives the lane against a plain variable; these drive the STORE, with the
 * network mocked, because every one of these failures lived in the wiring between the two —
 * a merge committed as an undo step, a switch reported only after the previous upload
 * landed, a rename that re-filed a placeholder, a claim folded under a write still queued.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A stand-in for localStorage that also exposes its entries as own properties — the mark
 * store enumerates the key space with `Object.keys(localStorage)`, so a Map-backed fake would
 * answer getItem correctly and find nothing to move. Same shape as markAdopt.test.ts's.
 */
function memoryStorage(): Storage {
  const data: Record<string, string> = {};
  const api = {
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => void (data[k] = String(v)),
    removeItem: (k: string) => void delete data[k],
    clear: () => void Object.keys(data).forEach((k) => delete data[k]),
    key: (i: number) => Object.keys(data)[i] ?? null,
    get length() {
      return Object.keys(data).length;
    },
  };
  return new Proxy(api, {
    get: (t, p) => (p in t ? (t as any)[p] : data[p as string]),
    set: (_t, p, v) => {
      data[p as string] = String(v);
      return true;
    },
    has: (t, p) => p in t || p in data,
    ownKeys: () => Object.keys(data),
    getOwnPropertyDescriptor: (_t, p) => ({
      enumerable: true,
      configurable: true,
      value: data[p as string],
    }),
    deleteProperty: (_t, p) => {
      delete data[p as string];
      return true;
    },
  }) as unknown as Storage;
}

const stamp = (id: string, at = 1) => ({
  id,
  kind: "stamp" as const,
  symbol: "bowDown" as const,
  anchor: { kind: "note" as const, measure: 1, staff: 0, noteIndex: 0, dx: 0, dy: 0 },
  layer: "student" as const,
  at,
});

/** What the server answers a push with when nothing was there: the revision it was handed. */
const echoRev = async (_scoreId: string, _doc: string, rev: number): Promise<number | false> => rev;

/** The network, as the store sees it. Each test decides what the account answers. */
const fetchMarks = vi.fn();
const pushMarks = vi.fn(echoRev);

/** Fresh modules each time: accountScope binds its storage at module load, and the mocked
 *  api module has to be in place before markDoc's store is constructed. */
async function freshModules() {
  vi.resetModules();
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.doMock("../../api/marks.ts", () => ({
    MarksConflict: class MarksConflict extends Error {
      constructor(
        readonly doc: string | null,
        readonly rev: number,
      ) {
        super("marks changed on another device");
      }
    },
    fetchMarks,
    pushMarks,
    fetchMarkIndex: vi.fn(async () => []),
    deleteMarks: vi.fn(async () => false),
  }));
  const markDoc = await import("./markDoc.ts");
  const markScope = await import("./markScope.ts");
  const { accountScope } = await import("../../state/accountScope.ts");
  return { storage, markDoc, markScope, accountScope };
}

const remote = (scoreId: string, marks: ReturnType<typeof stamp>[], rev: number, serialize: (d: any) => string) => ({
  score_id: scoreId,
  doc: serialize({ scoreId, marks, rev }),
  rev,
  updated_at: "2026-09-13T00:00:00Z",
});

const ids = (marks: Array<{ id: string }>): string[] => marks.map((m) => m.id).sort();

beforeEach(() => {
  vi.unstubAllGlobals();
  fetchMarks.mockReset();
  fetchMarks.mockResolvedValue(null);
  pushMarks.mockReset();
  pushMarks.mockImplementation(echoRev);
});

describe("a merge from the account", () => {
  it("is not an undo step, and undo keeps what the account contributed", async () => {
    const { markDoc, accountScope } = await freshModules();
    const { useAnnot, addMark, canUndo, serializeDoc } = markDoc as any;
    fetchMarks.mockResolvedValue(remote("s1", [stamp("lesson", 100)], 7, serializeDoc));

    accountScope.switchTo("anna");
    await useAnnot.getState().open("s1");
    await vi.waitFor(() => {
      expect(ids(useAnnot.getState().history.present.marks)).toEqual(["lesson"]);
    });
    // Nothing has been drawn on this device: there is nothing to take back.
    expect(canUndo(useAnnot.getState().history)).toBe(false);

    // One fingering, then the habitual double-tap of Undo.
    useAnnot.getState().apply((d: any) => addMark(d, stamp("mine", 200)));
    useAnnot.getState().undo();
    useAnnot.getState().undo();
    // The second tap used to step over the merge and restore the pre-merge document — the
    // lesson's marks gone from the screen, and pushed up as the account's truth.
    expect(ids(useAnnot.getState().history.present.marks)).toEqual(["lesson"]);
  });
});

describe("switching scores while the previous upload is still in the air", () => {
  it("reports the next score as open the moment it is asked for", async () => {
    const { markDoc, accountScope } = await freshModules();
    const { useAnnot, addMark } = markDoc as any;
    let release!: (stored: number | false) => void;

    accountScope.switchTo("anna");
    await useAnnot.getState().open("s1");
    useAnnot.getState().apply((d: any) => addMark(d, stamp("on-a")));
    // The upload of piece A now takes as long as school wifi takes.
    pushMarks.mockImplementation(() => new Promise<number | false>((res) => (release = res)));

    const switching = useAnnot.getState().open("s2");
    // The readers gate drawing on these two, so they have to flip NOW, not after the round
    // trip: for as long as the flush took, the store used to report piece A as open and not
    // loading, and a stroke made on B's pages was committed to A's document.
    expect(useAnnot.getState().scoreId).toBe("s2");
    expect(useAnnot.getState().loading).toBe(true);
    // A surface that draws anyway loses the stroke rather than misfiling it under A.
    useAnnot.getState().apply((d: any) => addMark(d, stamp("stray")));
    expect(useAnnot.getState().history.present.marks).toHaveLength(0);

    await vi.waitFor(() => expect(pushMarks).toHaveBeenCalled());
    release(1);
    await switching;
    expect(useAnnot.getState().loading).toBe(false);

    // …and piece A is exactly what was drawn on it.
    await useAnnot.getState().open("s1");
    expect(ids(useAnnot.getState().history.present.marks)).toEqual(["on-a"]);
  });
});

describe("a rename that lands while the document is still being read", () => {
  it("re-opens under the new name instead of filing the placeholder over it", async () => {
    const { storage, markDoc, markScope, accountScope } = await freshModules();
    const { useAnnot, addMark, serializeDoc, parseDoc } = markDoc as any;
    const { emptyDoc } = await import("./types.ts");

    accountScope.switchTo("anna");
    storage.setItem(
      markScope.markKeyFor("anna", "s1"),
      serializeDoc(addMark(emptyDoc("s1"), stamp("before"))),
    );

    const opening = useAnnot.getState().open("s1");
    // Past the flushes and into the read: the moment the rename used to leave `loading` up
    // for good and queue an empty document under the name adoption had just filled.
    for (let i = 0; i < 3; i++) await Promise.resolve();
    expect(useAnnot.getState().loading).toBe(true);
    accountScope.rename("anna", "anna-smith");
    await opening;
    await useAnnot.getState().flush();

    await vi.waitFor(() => {
      expect(useAnnot.getState().loading).toBe(false);
      expect(ids(useAnnot.getState().history.present.marks)).toEqual(["before"]);
    });
    const underNew = storage.getItem(markScope.markKeyFor("anna-smith", "s1"));
    expect(underNew).not.toBeNull();
    expect(ids(parseDoc("s1", underNew).marks)).toEqual(["before"]);
  });
});

describe("claiming the signed-out pile with a pull's write still queued", () => {
  it("keeps the claimed marks and the account's", async () => {
    const { storage, markDoc, markScope, accountScope } = await freshModules();
    const { useAnnot, addMark, serializeDoc, parseDoc } = markDoc as any;
    const { emptyDoc } = await import("./types.ts");

    // Signed out, one stamp on s1.
    storage.setItem(
      markScope.markKeyFor(null, "s1"),
      serializeDoc(addMark(emptyDoc("s1"), stamp("claimed", 100))),
    );
    await useAnnot.getState().open("s1");
    expect(ids(useAnnot.getState().history.present.marks)).toEqual(["claimed"]);

    // Signing in re-opens s1 under the account and pulls its copy, which holds one mark the
    // device lacks; the merge that brings it queues a save with a 400ms debounce.
    fetchMarks.mockResolvedValue(remote("s1", [stamp("account", 200)], 5, serializeDoc));
    accountScope.switchTo("anna");
    await vi.waitFor(() => {
      expect(useAnnot.getState().loading).toBe(false);
      expect(ids(useAnnot.getState().history.present.marks)).toEqual(["account"]);
    });

    // "Yes, it's mine" — inside that debounce.
    accountScope.resolveClaim(true);

    await vi.waitFor(() => {
      expect(ids(useAnnot.getState().history.present.marks)).toEqual(["account", "claimed"]);
    });
    await useAnnot.getState().flush();
    const stored = storage.getItem(markScope.markKeyFor("anna", "s1"));
    expect(stored).not.toBeNull();
    expect(ids(parseDoc("s1", stored).marks)).toEqual(["account", "claimed"]);
  });
});
