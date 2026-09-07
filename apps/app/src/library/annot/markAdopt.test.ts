/**
 * Claiming the anonymous pile must not blank the score that is already open.
 *
 * accountScope switches the owner, reloads every store, and only THEN asks "is this
 * yours?". So by the time the mark store's absorbAnon runs, the store has already
 * re-opened the current score under the account and found nothing — the anonymous
 * marks have not moved yet. Adoption then moves them on disk, but nothing told the
 * live store to look again: the reader kept showing a blank page, and the next stroke
 * wrote that blank document over the marks the user had just claimed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A stand-in for localStorage that also exposes its entries as own properties.
 *
 * That detail is load-bearing here, not pedantry: the mark store enumerates the
 * key space with `Object.keys(localStorage)` (it has to — the mark keys are a
 * family, one per score, not a fixed list). A Map-backed fake answers getItem
 * correctly and `Object.keys` with its own method names, so adoption silently
 * finds nothing to adopt and the test passes for the wrong reason.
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
  const types = await import("./types.ts");
  const { accountScope } = await import("../../state/accountScope.ts");
  return { storage, markDoc, markScope, types, accountScope };
}

describe("claiming the anonymous pile with a score already open", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("re-reads the adopted document instead of leaving the reader blank", async () => {
    const { storage, markDoc, markScope, types, accountScope } = await freshModules();
    const { useAnnot, serializeDoc, addMark } = markDoc as any;
    const { emptyDoc } = types as any;

    // A student annotates while signed out: one stamp on score s1, under the bare key.
    const doc = addMark(emptyDoc("s1"), {
      id: "m1",
      kind: "stamp",
      glyph: "1",
      measure: 1,
      noteIndex: 0,
    } as any);
    storage.setItem(markScope.markKeyFor(null, "s1"), serializeDoc(doc));

    await useAnnot.getState().open("s1");
    expect(useAnnot.getState().history.present.marks).toHaveLength(1);

    // They sign in, and answer "yes, it's mine".
    accountScope.switchTo("anna");
    // Let the reload settle BEFORE answering. This is not incidental to the test —
    // it is the bug. switchTo reloads every store, which re-opens this score under
    // the account and finds nothing, and the user then looks at that blank page for
    // as long as it takes them to read the prompt. Answering while the re-open is
    // still in flight lets it read storage after adoption and quietly succeed, which
    // is why this has to wait for the empty state first.
    await vi.waitFor(() => {
      expect(useAnnot.getState().scoreId).toBe("s1");
      expect(useAnnot.getState().loading).toBe(false);
    });
    expect(useAnnot.getState().history.present.marks).toHaveLength(0);

    accountScope.resolveClaim(true);

    // The marks moved to the account's key...
    expect(storage.getItem(markScope.markKeyFor("anna", "s1"))).not.toBeNull();
    expect(storage.getItem(markScope.markKeyFor(null, "s1"))).toBeNull();
    // ...and, the part that was broken, the OPEN document shows them. The re-open
    // is async, so poll the assertion itself rather than a loading flag that is
    // briefly false between the reset and the read.
    await vi.waitFor(() => {
      expect(useAnnot.getState().history.present.marks).toHaveLength(1);
    });
  });

  it("still shows nothing when the pile is disowned", async () => {
    const { storage, markDoc, markScope, types, accountScope } = await freshModules();
    const { useAnnot, serializeDoc, addMark } = markDoc as any;
    const { emptyDoc } = types as any;

    const doc = addMark(emptyDoc("s1"), {
      id: "m1",
      kind: "stamp",
      glyph: "1",
      measure: 1,
      noteIndex: 0,
    } as any);
    storage.setItem(markScope.markKeyFor(null, "s1"), serializeDoc(doc));

    await useAnnot.getState().open("s1");
    accountScope.switchTo("anna");
    accountScope.resolveClaim(false);
    await vi.waitFor(() => {
      expect(useAnnot.getState().loading).toBe(false);
    });

    expect(useAnnot.getState().history.present.marks).toHaveLength(0);
  });
});
