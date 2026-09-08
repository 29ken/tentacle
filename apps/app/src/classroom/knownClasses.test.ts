/**
 * Noticing a class that went away while the app was closed.
 *
 * A teacher removing a student on Friday evening is the ordinary case, and the
 * list the Classes tab is handed on Monday is already the one without the class
 * — so a per-mount memory of "what was here before" had nothing to compare and
 * the class's roster, gradebook and feedback threads stayed on disk for ever.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Account-scoped storage: it has to exist before accountScope is imported, or
// the scope manager builds itself storage-less. See useInstrument.test.
const { store } = vi.hoisted(() => {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  } as never;
  return { store };
});

const { droppedClasses, reconcileClasses } = await import("./knownClasses.ts");

beforeEach(() => store.clear());

describe("droppedClasses", () => {
  it("names what has gone and nothing else", () => {
    expect(droppedClasses([7, 8], [8])).toEqual([7]);
    expect(droppedClasses([7, 8], [8, 9])).toEqual([7]); // a new class is not a loss
    expect(droppedClasses([], [8])).toEqual([]);
    expect(droppedClasses([7], [7])).toEqual([]);
  });
});

describe("reconcileClasses", () => {
  it("reports a class that vanished BETWEEN sessions", () => {
    reconcileClasses([7, 8]); // Friday: Chloe is in Orchestra 7 and 8
    expect(reconcileClasses([8])).toEqual([7]); // Monday, first list of the run
  });

  it("reports nothing on a first run, or when the list is unchanged", () => {
    expect(reconcileClasses([7, 8])).toEqual([]);
    expect(reconcileClasses([7, 8])).toEqual([]);
  });

  it("reports each class once, not on every later delivery", () => {
    reconcileClasses([7, 8]);
    expect(reconcileClasses([8])).toEqual([7]);
    expect(reconcileClasses([8])).toEqual([]);
  });

  it("still works when storage is unreadable", () => {
    store.set("tentacle.classknown.v1", "{not json");
    expect(reconcileClasses([8])).toEqual([]);
    expect(reconcileClasses([])).toEqual([8]);
  });
});
