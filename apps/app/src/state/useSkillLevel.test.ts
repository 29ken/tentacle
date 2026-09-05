import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSkillLevel, useSkillLevel } from "./useSkillLevel.ts";
import { accountScope } from "./accountScope.ts";
import { DEFAULT_BANDS, LEVEL_BANDS } from "../scoring/grade.ts";

// The store's guarded localStorage no-ops under the node test env, and the level is
// ACCOUNT-scoped — so the storage has to exist before accountScope is imported, or
// the scope manager builds itself storage-less and every key stays bare. vi.hoisted
// runs ahead of the imports above, which is the only place that can happen.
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

beforeEach(() => {
  accountScope.switchTo(null); // back to the anonymous scope
  store.clear();
  useSkillLevel.getState().setLevel(null); // reset to unset for each test
});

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

describe("useSkillLevel — one player's strictness, not the device's", () => {
  it("keeps each account's level to itself", () => {
    accountScope.switchTo("ken");
    useSkillLevel.getState().setLevel("advanced");

    accountScope.switchTo(null); // sign out
    accountScope.switchTo("sam"); // the next student on a shared iPad

    // Onboarding is a device flag, so sam is never asked — and used to be graded
    // against ken's advanced bands, with every run stamped with ken's grader config.
    expect(useSkillLevel.getState().level).toBeNull();
    expect(useSkillLevel.getState().bands).toEqual(DEFAULT_BANDS);
  });

  it("carries a level picked before signing in into the account", () => {
    useSkillLevel.getState().setLevel("advanced"); // onboarding runs signed out
    accountScope.switchTo("ken");

    expect(useSkillLevel.getState().level).toBe("advanced");
    expect(store.get("tentacle.skillLevel")).toBeUndefined(); // absorbed, not left behind
  });

  it("never over a level the account already declared", () => {
    accountScope.switchTo("ken");
    useSkillLevel.getState().setLevel("beginner");
    accountScope.switchTo(null);
    useSkillLevel.getState().setLevel("advanced"); // someone else, signed out

    accountScope.switchTo("ken");
    expect(useSkillLevel.getState().level).toBe("beginner");
  });

  it("goes with the account on a sign-out purge", () => {
    accountScope.switchTo("ken");
    useSkillLevel.getState().setLevel("advanced");
    accountScope.switchTo(null);
    accountScope.clearAccount("ken");

    accountScope.switchTo("ken");
    expect(useSkillLevel.getState().level).toBeNull();
  });
});
