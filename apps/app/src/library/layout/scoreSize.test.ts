import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadScoreSize,
  parseEngravingSize,
  saveScoreSize,
  scoreSizeKey,
} from "./scoreSize.ts";

/** A tiny in-memory localStorage — vitest's node env has none of its own. */
function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("parseEngravingSize (the pure gate every read goes through)", () => {
  it("accepts exactly the preset keys", () => {
    expect(parseEngravingSize("S")).toBe("S");
    expect(parseEngravingSize("M")).toBe("M");
    expect(parseEngravingSize("L")).toBe("L");
    expect(parseEngravingSize("XL")).toBe("XL");
  });

  it("rejects junk as 'nothing stored' rather than inventing a size", () => {
    expect(parseEngravingSize("XXL")).toBeNull();
    expect(parseEngravingSize("l")).toBeNull(); // case matters — the stored value is ours
    expect(parseEngravingSize("")).toBeNull();
    expect(parseEngravingSize(null)).toBeNull();
    expect(parseEngravingSize(undefined)).toBeNull();
  });
});

describe("per-score size storage", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips a chosen size", () => {
    saveScoreSize("imslp:123", "XL");
    expect(loadScoreSize("imslp:123")).toBe("XL");
  });

  it("is namespaced per score — one piece never reads another's size", () => {
    saveScoreSize("imslp:123", "S");
    saveScoreSize("upload:9", "XL");
    expect(loadScoreSize("imslp:123")).toBe("S");
    expect(loadScoreSize("upload:9")).toBe("XL");
  });

  it("is null for a score that never chose one", () => {
    expect(loadScoreSize("imslp:999")).toBeNull();
  });

  it("treats a corrupt stored value as never-chosen", () => {
    localStorage.setItem(scoreSizeKey("imslp:123"), "enormous");
    expect(loadScoreSize("imslp:123")).toBeNull();
  });
});

describe("without localStorage at all (the pure fallback paths)", () => {
  // `undefined` makes `typeof localStorage === "undefined"` true even if the host later grows
  // a real WebStorage — this pins the guard itself, not the environment's accidents.
  beforeEach(() => vi.stubGlobal("localStorage", undefined));
  afterEach(() => vi.unstubAllGlobals());

  it("reads as never-chosen and writes without throwing", () => {
    expect(loadScoreSize("imslp:123")).toBeNull();
    expect(() => saveScoreSize("imslp:123", "M")).not.toThrow();
  });
});

describe("with a storage that throws (private mode / quota)", () => {
  beforeEach(() =>
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    }),
  );
  afterEach(() => vi.unstubAllGlobals());

  it("degrades to never-chosen instead of taking the reader down", () => {
    expect(loadScoreSize("imslp:123")).toBeNull();
    expect(() => saveScoreSize("imslp:123", "M")).not.toThrow();
  });
});
