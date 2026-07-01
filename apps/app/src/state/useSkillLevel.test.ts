import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSkillLevel, useSkillLevel } from "./useSkillLevel.ts";
import { DEFAULT_BANDS, LEVEL_BANDS } from "../scoring/grade.ts";

// The store's guarded localStorage no-ops under the node test env; stub an
// in-memory localStorage so persistence + load can be exercised.
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  });
  useSkillLevel.getState().setLevel(null); // reset to unset for each test
});
afterEach(() => vi.unstubAllGlobals());

describe("useSkillLevel", () => {
  it("is unset by default and reports the historical bands", () => {
    expect(useSkillLevel.getState().level).toBeNull();
    expect(useSkillLevel.getState().bands).toEqual(DEFAULT_BANDS);
  });

  it("setLevel updates level + bands and persists (round-trips through localStorage)", () => {
    useSkillLevel.getState().setLevel("advanced");
    expect(useSkillLevel.getState().level).toBe("advanced");
    expect(useSkillLevel.getState().bands).toEqual(LEVEL_BANDS.advanced);
    expect(loadSkillLevel()).toBe("advanced");
  });

  it("setLevel(null) clears back to unset + default bands", () => {
    useSkillLevel.getState().setLevel("beginner");
    useSkillLevel.getState().setLevel(null);
    expect(useSkillLevel.getState().level).toBeNull();
    expect(useSkillLevel.getState().bands).toEqual(DEFAULT_BANDS);
    expect(loadSkillLevel()).toBeNull();
  });

  it("ignores an invalid level", () => {
    useSkillLevel.getState().setLevel("wizard" as never);
    expect(useSkillLevel.getState().level).toBeNull();
    expect(useSkillLevel.getState().bands).toEqual(DEFAULT_BANDS);
  });
});
