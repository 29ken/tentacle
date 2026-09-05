import { describe, expect, it } from "vitest";
import {
  clearPending,
  forgetPending,
  isPending,
  movePending,
  notePending,
  pendingFor,
  PENDING_KEY,
  type PendingStorage,
} from "./markPending.ts";

/** A storage that lives in a Map, so these run with no DOM. Mirrors recordings.test. */
const fakeStorage = (seed: Record<string, string> = {}) => {
  const map = new Map(Object.entries(seed));
  const storage: PendingStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
  return { storage, map };
};

describe("markPending", () => {
  it("remembers a document per owner, and forgets it once the account takes it", () => {
    const { storage } = fakeStorage();
    notePending("ken", "s1", storage);
    notePending("ken", "s2", storage);
    notePending(null, "s3", storage);

    expect(pendingFor("ken", storage)).toEqual(["s1", "s2"]);
    expect(pendingFor(null, storage)).toEqual(["s3"]);
    expect(isPending("ken", "s1", storage)).toBe(true);
    expect(isPending("sam", "s1", storage)).toBe(false); // another account's, not theirs

    clearPending("ken", "s1", storage);
    expect(pendingFor("ken", storage)).toEqual(["s2"]);
  });

  it("does not list the same document twice", () => {
    const { storage } = fakeStorage();
    notePending("ken", "s1", storage);
    notePending("ken", "s1", storage);
    expect(pendingFor("ken", storage)).toEqual(["s1"]);
  });

  it("moves with the documents when they change owner, unioned", () => {
    // Absorption and a rename re-file the documents; whether the account has them
    // does not change, so the marker has to travel with them.
    const { storage } = fakeStorage();
    notePending(null, "s1", storage);
    notePending("ken", "s2", storage);
    movePending(null, "ken", storage);
    expect(pendingFor(null, storage)).toEqual([]);
    expect(pendingFor("ken", storage).sort()).toEqual(["s1", "s2"]);
  });

  it("forgets an owner outright when the documents are deleted on purpose", () => {
    const { storage } = fakeStorage();
    notePending(null, "s1", storage);
    forgetPending(null, storage); // "no, it isn't mine"
    expect(pendingFor(null, storage)).toEqual([]);
  });

  it("reads an unusable store as empty rather than throwing on a purge path", () => {
    const { storage } = fakeStorage({ [PENDING_KEY]: "{not json" });
    expect(pendingFor("ken", storage)).toEqual([]);
    const angry: PendingStorage = {
      getItem: () => {
        throw new Error("disabled");
      },
      setItem: () => {
        throw new Error("disabled");
      },
    };
    expect(pendingFor("ken", angry)).toEqual([]);
  });

  it("keeps its key out of the tentacle.marks. family", () => {
    // parseMarkKey and purgeLibrary's sweep both go by that prefix — under it, this
    // bookkeeping would read as a document and be deleted with the rest.
    expect(PENDING_KEY.startsWith("tentacle.marks.")).toBe(false);
  });
});
