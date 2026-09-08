/**
 * A renamed account must keep collecting the marks drawn after the rename.
 *
 * accountScope.rename moves every scoped key, tells each store to follow, and only THEN
 * switches the owner. The mark store's half of that used to be storage-only: the keys moved,
 * but the LIVE store went on filing its debounced saves under the name captured at `open`. So
 * every stroke drawn after a rename was written to a key nothing reads again — invisible on
 * the next open, invisible to the purges, and gone for good if the upload never landed (a
 * school pilot renaming accounts to real names, then a train with no signal).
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

/** Fresh modules each time: accountScope binds its storage at module load. */
async function freshModules() {
  vi.resetModules();
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const markDoc = await import("./markDoc.ts");
  const markScope = await import("./markScope.ts");
  const { accountScope } = await import("../../state/accountScope.ts");
  return { storage, markDoc, markScope, accountScope };
}

const stamp = (id: string) => ({
  id,
  kind: "stamp" as const,
  symbol: "bowDown" as const,
  anchor: { kind: "note" as const, measure: 1, staff: 0, noteIndex: 0, dx: 0, dy: 0 },
  layer: "student" as const,
  at: 1,
});

describe("renaming the account with a score open", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("files marks drawn after the rename under the NEW name", async () => {
    const { storage, markDoc, markScope, accountScope } = await freshModules();
    const { useAnnot, addMark, parseDoc } = markDoc as any;

    accountScope.switchTo("anna");
    await useAnnot.getState().open("s1");
    useAnnot.getState().apply((d: any) => addMark(d, stamp("before")));
    await useAnnot.getState().flush();

    accountScope.rename("anna", "anna-smith");

    // The lesson carries on: the next fingering is drawn on the same open score.
    useAnnot.getState().apply((d: any) => addMark(d, stamp("after")));
    await useAnnot.getState().flush();

    const underNew = storage.getItem(markScope.markKeyFor("anna-smith", "s1"));
    expect(underNew).not.toBeNull();
    expect(parseDoc("s1", underNew).marks.map((m: any) => m.id).sort()).toEqual([
      "after",
      "before",
    ]);
    // …and nothing was left behind under the old name for the purges to miss.
    expect(storage.getItem(markScope.markKeyFor("anna", "s1"))).toBeNull();
  });

  it("re-reads the same marks when the score is opened again", async () => {
    const { markDoc, accountScope } = await freshModules();
    const { useAnnot, addMark } = markDoc as any;

    accountScope.switchTo("anna");
    await useAnnot.getState().open("s1");
    useAnnot.getState().apply((d: any) => addMark(d, stamp("before")));
    await useAnnot.getState().flush();
    accountScope.rename("anna", "anna-smith");
    useAnnot.getState().apply((d: any) => addMark(d, stamp("after")));
    await useAnnot.getState().flush();

    // Closing the piece and coming back is where the loss showed: the reader used to reopen
    // on the pre-rename document with the whole session's markings missing.
    await useAnnot.getState().open("s2");
    await useAnnot.getState().open("s1");
    expect(useAnnot.getState().history.present.marks.map((m: any) => m.id).sort()).toEqual([
      "after",
      "before",
    ]);
  });
});
