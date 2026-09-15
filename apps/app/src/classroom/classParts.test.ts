/**
 * Which import a class part re-opens. The stake is that a teacher REPLACES a
 * part — page 3 was missing from the scan — and the student who had already
 * opened the old one went on practising it, from a card printing the new file's
 * name above a button that opened the old bytes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// The store is account-scoped, so the storage has to exist before accountScope
// is imported or the scope manager builds itself storage-less. vi.hoisted runs
// ahead of the imports below, which is the only place that can happen.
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

const { matchingImport, rememberImport, savedImport } = await import("./classParts.ts");

const KEY = "tentacle.classparts.v1";
const VIOLA = { filename: "viola_part.pdf", size_bytes: 240_000 };

beforeEach(() => store.clear());

describe("matchingImport", () => {
  it("reuses the import made from these exact bytes", () => {
    const entry = { id: "imp_abc", filename: "viola_part.pdf", size: 240_000 };
    expect(matchingImport(entry, VIOLA)).toBe("imp_abc");
  });

  it("refuses an import made from a part that has since been replaced", () => {
    // Same assignment, same file name, a corrected scan: the only thing that
    // differs is the size, and it is the only thing that CAN differ here.
    const entry = { id: "imp_abc", filename: "viola_part.pdf", size: 240_000 };
    expect(matchingImport(entry, { filename: "viola_part.pdf", size_bytes: 261_004 })).toBeNull();
    expect(matchingImport(entry, { filename: "viola_v2.pdf", size_bytes: 240_000 })).toBeNull();
  });

  it("has nothing to reuse when the part was never opened", () => {
    expect(matchingImport(undefined, VIOLA)).toBeNull();
  });

  it("trusts an entry written before parts had an identity", () => {
    // A bare id is the old shape. Those students are reading a part they have
    // annotated; re-importing on upgrade would cost them that.
    expect(matchingImport("imp_old", VIOLA)).toBe("imp_old");
  });
});

describe("savedImport", () => {
  it("round-trips what was remembered", () => {
    rememberImport(812, "imp_abc", VIOLA);
    expect(savedImport(812, VIOLA)).toBe("imp_abc");
  });

  it("forgets the import when the teacher replaces the part", () => {
    rememberImport(812, "imp_abc", VIOLA);
    expect(savedImport(812, { filename: "viola_part.pdf", size_bytes: 261_004 })).toBeNull();
  });

  it("keeps one assignment's part out of another's", () => {
    rememberImport(812, "imp_abc", VIOLA);
    expect(savedImport(813, VIOLA)).toBeNull();
  });

  it("adopts a legacy entry, so the NEXT replacement is noticed", () => {
    store.set(KEY, JSON.stringify({ "812": "imp_old" }));
    expect(savedImport(812, VIOLA)).toBe("imp_old");
    expect(JSON.parse(store.get(KEY)!)).toEqual({
      "812": { id: "imp_old", filename: "viola_part.pdf", size: 240_000 },
    });
    expect(savedImport(812, { filename: "viola_part.pdf", size_bytes: 261_004 })).toBeNull();
  });

  it("forgets an import the student has deleted from Library", () => {
    // Freed for space, say. Nothing told this map, and the reader has no bytes
    // for the id — so the card must go back to downloading, not keep offering
    // a button that opens an error until sign-out.
    rememberImport(812, "imp_abc", VIOLA);
    expect(savedImport(812, VIOLA, (id) => id !== "imp_abc")).toBeNull();
    // Forgotten for good, not just for this call: even a caller that does not
    // ask the library sees nothing to reuse.
    expect(savedImport(812, VIOLA)).toBeNull();
  });

  it("keeps an import the library still holds", () => {
    rememberImport(812, "imp_abc", VIOLA);
    expect(savedImport(812, VIOLA, (id) => id === "imp_abc")).toBe("imp_abc");
  });

  it("survives junk in storage", () => {
    store.set(KEY, "{not json");
    expect(savedImport(812, VIOLA)).toBeNull();
  });
});
