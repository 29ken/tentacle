/**
 * Scope-manager mechanics: which storage keys are live for whom, the one-time
 * adoption/absorption flows, and that one account's bucket can never bleed
 * into another's. Uses an in-memory Storage stand-in (vitest runs in Node).
 */
import { describe, expect, it } from "vitest";
import {
  createScopeManager,
  SCOPE_KEY,
  SCOPED_BASES,
  type ScopedStore,
} from "./accountScope.ts";

const HISTORY = "tentacle.history.v1"; // representative scoped base

function memStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

/** A fake store that records calls and, on absorb, notes what it could read. */
function fakeStore() {
  const calls: string[] = [];
  const seen: Record<string, string | null> = {};
  const store: ScopedStore = {
    reload: () => void calls.push("reload"),
    absorbAnon: (read) => {
      calls.push("absorb");
      seen[HISTORY] = read(HISTORY);
    },
  };
  return { store, calls, seen };
}

const signedInAs = (username: string) => ({
  "tentacle.community.v1": JSON.stringify({ user: { username } }),
});

describe("startup scope resolution", () => {
  it("defaults to anonymous (bare keys) and persists the choice", () => {
    const storage = memStorage({ [HISTORY]: "[1]" });
    const scope = createScopeManager(storage);
    expect(scope.owner()).toBeNull();
    expect(scope.scopedKey(HISTORY)).toBe(HISTORY);
    expect(storage.getItem(SCOPE_KEY)).toBe("");
    expect(storage.getItem(HISTORY)).toBe("[1]"); // untouched
  });

  it("first run while signed in adopts legacy bare keys into that account", () => {
    const storage = memStorage({ ...signedInAs("ken"), [HISTORY]: "[1]" });
    const scope = createScopeManager(storage);
    expect(scope.owner()).toBe("ken");
    expect(scope.scopedKey(HISTORY)).toBe(`${HISTORY}::u:ken`);
    expect(storage.getItem(`${HISTORY}::u:ken`)).toBe("[1]");
    expect(storage.getItem(HISTORY)).toBeNull(); // moved, not copied
  });

  it("a later boot respects the persisted scope without re-adopting", () => {
    const storage = memStorage({
      ...signedInAs("ken"),
      [SCOPE_KEY]: "ken",
      [HISTORY]: "[anon-later]", // new anonymous data must stay anonymous
      [`${HISTORY}::u:ken`]: "[kens]",
    });
    const scope = createScopeManager(storage);
    expect(scope.owner()).toBe("ken");
    expect(storage.getItem(HISTORY)).toBe("[anon-later]");
    expect(storage.getItem(`${HISTORY}::u:ken`)).toBe("[kens]");
  });

  it("a persisted scope that disagrees with the auth store defers to auth", () => {
    // e.g. storage restored from a device backup taken while someone else used it
    const storage = memStorage({ ...signedInAs("ken"), [SCOPE_KEY]: "grace" });
    const scope = createScopeManager(storage);
    expect(scope.owner()).toBe("ken");
    expect(storage.getItem(SCOPE_KEY)).toBe("ken");
  });
});

describe("switchTo", () => {
  it("sign-in reloads stores, absorbs the anonymous bucket once, then clears it", () => {
    const storage = memStorage({ [SCOPE_KEY]: "", [HISTORY]: "[anon]" });
    const scope = createScopeManager(storage);
    const { store, calls, seen } = fakeStore();
    scope.register(store);

    scope.switchTo("ken");
    expect(calls).toEqual(["reload", "absorb"]); // reload first, then absorb
    expect(seen[HISTORY]).toBe("[anon]"); // absorb could still read the anon data
    for (const base of SCOPED_BASES) expect(storage.getItem(base)).toBeNull();
    expect(scope.owner()).toBe("ken");
    expect(storage.getItem(SCOPE_KEY)).toBe("ken");
  });

  it("sign-out reloads but never absorbs, and leaves the account bucket cached", () => {
    const storage = memStorage({ [SCOPE_KEY]: "ken", ...signedInAs("ken") });
    const scope = createScopeManager(storage);
    storage.setItem(`${HISTORY}::u:ken`, "[kens]");
    const { store, calls } = fakeStore();
    scope.register(store);

    scope.switchTo(null);
    expect(calls).toEqual(["reload"]);
    expect(scope.owner()).toBeNull();
    expect(storage.getItem(`${HISTORY}::u:ken`)).toBe("[kens]"); // cached, hidden
    expect(storage.getItem(HISTORY)).toBeNull(); // anonymous view is empty
  });

  it("is a no-op when the scope does not change", () => {
    const scope = createScopeManager(memStorage({ [SCOPE_KEY]: "" }));
    const { store, calls } = fakeStore();
    scope.register(store);
    scope.switchTo(null);
    expect(calls).toEqual([]);
  });

  it("never leaks one account's bucket into another's", () => {
    const storage = memStorage({ [SCOPE_KEY]: "", [HISTORY]: "[anon]" });
    const scope = createScopeManager(storage);
    const { store, seen } = fakeStore();
    scope.register(store);

    scope.switchTo("alice"); // absorbs the anon bucket
    storage.setItem(`${HISTORY}::u:alice`, "[alices]");
    scope.switchTo(null); // alice signs out
    scope.switchTo("bob"); // bob signs in on the same device

    expect(seen[HISTORY]).toBeNull(); // bob's absorb found nothing to take
    expect(scope.scopedKey(HISTORY)).toBe(`${HISTORY}::u:bob`);
    expect(storage.getItem(`${HISTORY}::u:alice`)).toBe("[alices]"); // intact
  });
});

describe("clearAccount", () => {
  it("erases every scoped bucket for the account, leaving others untouched", () => {
    const storage = memStorage({ [SCOPE_KEY]: "" });
    const scope = createScopeManager(storage);
    for (const base of SCOPED_BASES) {
      storage.setItem(`${base}::u:ken`, "[kens]");
      storage.setItem(`${base}::u:grace`, "[graces]");
    }

    scope.clearAccount("ken");

    for (const base of SCOPED_BASES) {
      expect(storage.getItem(`${base}::u:ken`)).toBeNull(); // ken's copy gone
      expect(storage.getItem(`${base}::u:grace`)).toBe("[graces]"); // grace's intact
    }
  });

  it("is a no-op for a null/empty username", () => {
    const storage = memStorage({ [`${HISTORY}::u:ken`]: "[kens]" });
    const scope = createScopeManager(storage);
    scope.clearAccount(null);
    scope.clearAccount("");
    expect(storage.getItem(`${HISTORY}::u:ken`)).toBe("[kens]");
  });
});

describe("rename", () => {
  it("moves the account's bucket to the new username and keeps it active", () => {
    const storage = memStorage({ [SCOPE_KEY]: "ken", ...signedInAs("ken") });
    const scope = createScopeManager(storage);
    storage.setItem(`${HISTORY}::u:ken`, "[kens]");

    scope.rename("ken", "kenji");
    expect(storage.getItem(`${HISTORY}::u:kenji`)).toBe("[kens]");
    expect(storage.getItem(`${HISTORY}::u:ken`)).toBeNull();
    expect(scope.owner()).toBe("kenji");
    expect(scope.scopedKey(HISTORY)).toBe(`${HISTORY}::u:kenji`);
    expect(storage.getItem(SCOPE_KEY)).toBe("kenji");
  });

  it("never clobbers data already stored under the target name", () => {
    const storage = memStorage({ [SCOPE_KEY]: "" });
    const scope = createScopeManager(storage);
    storage.setItem(`${HISTORY}::u:old`, "[olds]");
    storage.setItem(`${HISTORY}::u:new`, "[news]");
    scope.rename("old", "new");
    expect(storage.getItem(`${HISTORY}::u:new`)).toBe("[news]");
  });
});

describe("without storage", () => {
  it("degrades to unscoped keys and never absorbs", () => {
    const scope = createScopeManager(null);
    const { store, calls } = fakeStore();
    scope.register(store);
    expect(scope.scopedKey(HISTORY)).toBe(HISTORY);
    scope.switchTo("ken");
    expect(calls).toEqual(["reload"]); // detach still happens, no absorb
  });
});
