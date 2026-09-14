/**
 * Scope-manager mechanics: which storage keys are live for whom, the one-time
 * adoption/absorption flows, and that one account's bucket can never bleed
 * into another's. Uses an in-memory Storage stand-in (vitest runs in Node).
 */
import { describe, expect, it } from "vitest";
import {
  CLAIM_KEY,
  createScopeManager,
  SCOPE_KEY,
  SCOPED_BASES,
  scopeSuffix,
  type AnonClaim,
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

  it("tells registered stores to erase their durable copy of that account", () => {
    // The whole point of the purge is that a signed-out account leaves nothing on a
    // shared device. Deleting the localStorage keys alone doesn't do that: the practice
    // archive is an uncapped IndexedDB store, so without this fan-out it survives the
    // sign-out AND rehydrates the moment that username signs back in.
    const storage = memStorage({ [SCOPE_KEY]: "" });
    const scope = createScopeManager(storage);
    const cleared: string[] = [];
    scope.register({ reload: () => {}, absorbAnon: () => {}, clearAccount: (u) => void cleared.push(u) });

    scope.clearAccount("ken");
    expect(cleared).toEqual(["ken"]); // by NAME: the active scope is already anonymous here

    scope.clearAccount(null);
    expect(cleared).toEqual(["ken"]); // …and nothing is erased for nobody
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

  it("tells registered stores to re-key their durable copy too", () => {
    // Moving the localStorage keys is only half the move. A store keyed by the owner
    // NAME (the IndexedDB practice archive) is otherwise orphaned under the old one:
    // invisible to the app, and unerasable — clear-all and the sign-out purge both
    // scope to the CURRENT name.
    const storage = memStorage({ [SCOPE_KEY]: "ken", ...signedInAs("ken") });
    const scope = createScopeManager(storage);
    const moves: string[] = [];
    scope.register({ reload: () => {}, absorbAnon: () => {}, rename: (f, t) => void moves.push(`${f}->${t}`) });

    scope.rename("ken", "kenji");
    expect(moves).toEqual(["ken->kenji"]);

    scope.rename("kenji", "kenji"); // same name, and…
    scope.rename("", "kenji"); // …a nameless move are both no-ops
    expect(moves).toEqual(["ken->kenji"]);
  });
});

/**
 * The claim question. Absorption is silent when the anonymous bucket holds nothing
 * worth asking about (the ordinary phone sign-in), and pauses for an answer when it
 * does — because on a shared device that bucket is one undivided pile and the first
 * student to sign in would otherwise inherit the whole class's practice.
 */
describe("anonymous claim", () => {
  /** A store that reports practice sitting in the anonymous bucket. */
  function claimingStore(claim: Partial<AnonClaim> | null) {
    const calls: string[] = [];
    const store: ScopedStore = {
      reload: () => void calls.push("reload"),
      absorbAnon: () => void calls.push("absorb"),
      anonClaim: () => claim,
      discardAnon: () => void calls.push("discard"),
    };
    return { store, calls };
  }

  const anonBucket = () => memStorage({ [SCOPE_KEY]: "", [HISTORY]: "[anon]" });

  it("holds the merge and raises a claim when the bucket has practice", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore({ minutes: 42, takes: 3 });
    scope.register(store);

    scope.switchTo("ken");
    expect(calls).toEqual(["reload"]); // reloaded, but NOT absorbed
    expect(scope.pendingClaim()).toEqual({ minutes: 42, takes: 3, marked: 0, scans: 0 });
    expect(storage.getItem(HISTORY)).toBe("[anon]"); // bucket left intact
    expect(storage.getItem(CLAIM_KEY)).toBe("ken"); // so a kill re-asks
    expect(scope.owner()).toBe("ken"); // the account is live regardless
  });

  it("absorbs silently when there is nothing worth claiming", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore(null);
    scope.register(store);

    scope.switchTo("ken");
    expect(calls).toEqual(["reload", "absorb"]);
    expect(scope.pendingClaim()).toBeNull();
    expect(storage.getItem(CLAIM_KEY)).toBeNull();
  });

  it("a bucket of nothing but markings still stops and asks", () => {
    // The regression: marks and scans were absorbed by a claim that could not see
    // them, so a student who annotated a part without recording a graded take had
    // their markings adopted into the next account with no prompt at all.
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore({ marked: 2 });
    scope.register(store);

    scope.switchTo("ken");
    expect(calls).toEqual(["reload"]); // held, not absorbed
    expect(scope.pendingClaim()).toEqual({ minutes: 0, takes: 0, marked: 2, scans: 0 });
  });

  it("counts the imported scans too, even though nothing moves them", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store } = claimingStore({ scans: 4 });
    scope.register(store);

    scope.switchTo("ken");
    expect(scope.pendingClaim()).toEqual({ minutes: 0, takes: 0, marked: 0, scans: 4 });
  });

  it("a bucket of empty counts is not worth asking about", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore({ minutes: 0, takes: 0 });
    scope.register(store);

    scope.switchTo("ken");
    expect(calls).toEqual(["reload", "absorb"]);
    expect(scope.pendingClaim()).toBeNull();
  });

  it("keeping the claim absorbs the bucket, then clears it", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore({ minutes: 42, takes: 3 });
    scope.register(store);

    scope.switchTo("ken");
    scope.resolveClaim(true);
    expect(calls).toEqual(["reload", "absorb"]);
    for (const base of SCOPED_BASES) expect(storage.getItem(base)).toBeNull();
    expect(scope.pendingClaim()).toBeNull();
    expect(storage.getItem(CLAIM_KEY)).toBeNull();
  });

  it("discarding the claim drops the bucket without absorbing it", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore({ minutes: 42, takes: 3 });
    scope.register(store);

    scope.switchTo("ken");
    scope.resolveClaim(false);
    // discardAnon, never absorbAnon — the durable twin goes with the raw keys.
    expect(calls).toEqual(["reload", "discard"]);
    expect(storage.getItem(HISTORY)).toBeNull();
    expect(scope.pendingClaim()).toBeNull();
    expect(storage.getItem(CLAIM_KEY)).toBeNull();
  });

  it("asks exactly once — a resolved claim does not come back", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore({ minutes: 42, takes: 3 });
    scope.register(store);

    scope.switchTo("ken");
    scope.resolveClaim(true);
    scope.resolveClaim(true); // a double-tap must not absorb twice
    expect(calls).toEqual(["reload", "absorb"]);
  });

  it("re-asks a claim a previous launch never answered", () => {
    const storage = memStorage({
      ...signedInAs("ken"),
      [SCOPE_KEY]: "ken",
      [CLAIM_KEY]: "ken",
      [HISTORY]: "[anon]",
    });
    const scope = createScopeManager(storage);
    scope.register(claimingStore({ minutes: 42 }).store);

    // Not computed at construction: no store had registered yet.
    expect(scope.pendingClaim()).toBeNull();
    scope.refreshClaim();
    expect(scope.pendingClaim()).toEqual({ minutes: 42, takes: 0, marked: 0, scans: 0 });
  });

  it("ignores a claim marker left behind by a different account", () => {
    const storage = memStorage({
      ...signedInAs("sam"),
      [SCOPE_KEY]: "sam",
      [CLAIM_KEY]: "ken",
      [HISTORY]: "[anon]",
    });
    const scope = createScopeManager(storage);
    scope.register(claimingStore({ minutes: 42 }).store);

    scope.refreshClaim();
    expect(scope.pendingClaim()).toBeNull();
  });

  it("retires a stale marker when the bucket no longer holds anything, and absorbs", () => {
    const storage = memStorage({
      ...signedInAs("ken"),
      [SCOPE_KEY]: "ken",
      [CLAIM_KEY]: "ken",
    });
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore(null);
    scope.register(store);

    scope.refreshClaim();
    expect(scope.pendingClaim()).toBeNull();
    expect(storage.getItem(CLAIM_KEY)).toBeNull();
    // Nothing to ask settles the sign-in as switchTo would: a store holding something
    // back for the answer (the imports store's parked scans) gets its absorb.
    expect(calls).toEqual(["absorb"]);
  });

  it("signing out lapses an open claim and leaves the bucket anonymous", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    const { store, calls } = claimingStore({ minutes: 42, takes: 3 });
    scope.register(store);

    scope.switchTo("ken");
    scope.switchTo(null);
    expect(scope.pendingClaim()).toBeNull();
    expect(storage.getItem(CLAIM_KEY)).toBeNull();
    // The data was never theirs to take OR to delete — it stays anonymous, and
    // the next sign-in on this device asks again.
    expect(storage.getItem(HISTORY)).toBe("[anon]");
    expect(calls).toEqual(["reload", "reload"]);
  });

  it("notifies subscribers until they unsubscribe", () => {
    const storage = anonBucket();
    const scope = createScopeManager(storage);
    scope.register(claimingStore({ minutes: 42, takes: 3 }).store);

    let n = 0;
    const off = scope.onClaimChange(() => void n++);
    scope.switchTo("ken");
    expect(n).toBe(1);
    off();
    scope.resolveClaim(true);
    expect(n).toBe(1);
  });

  it("resolveClaim is a no-op when nothing is pending", () => {
    const scope = createScopeManager(anonBucket());
    const { store, calls } = claimingStore(null);
    scope.register(store);

    scope.resolveClaim(true);
    expect(calls).toEqual([]);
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

describe("a practice hold survives the sign-out purge", () => {
  const u = (base: string) => `${base}${scopeSuffix("ken")}`;

  it("keeps the practice buckets, and only those, while the hold is set", () => {
    const storage = memStorage({
      [u("tentacle.history.v1")]: "[1]",
      [u("tentacle.gamify.v1")]: "{}",
      [u("tentacle.studio.v1")]: "{}",
      [u("tentacle.lessons.v1")]: "[]",
      [u("tentacle.classseen.v1")]: "{}",
    });
    const scope = createScopeManager(storage);
    const cleared: Array<[string, boolean]> = [];
    scope.register({
      keys: [],
      reload: () => {},
      absorbAnon: () => {},
      clearAccount: (username: string, keep: boolean) => void cleared.push([username, keep]),
    } as never);

    scope.holdPractice("ken", "2026-01-01T00:00:00Z");
    expect(scope.practiceHeld("ken")).toBe(true);
    scope.clearAccount("ken");
    const left = storage.dump();
    // What the server never received stays, under ken's own scope…
    expect(left[u("tentacle.history.v1")]).toBe("[1]");
    expect(left[u("tentacle.gamify.v1")]).toBe("{}");
    expect(left[u("tentacle.studio.v1")]).toBe("{}");
    // …and everything else about the account is gone as before.
    expect(left[u("tentacle.lessons.v1")]).toBeUndefined();
    expect(left[u("tentacle.classseen.v1")]).toBeUndefined();
    // The durable stores were told to keep theirs too.
    expect(cleared).toEqual([["ken", true]]);

    // The upload lands on the next sign-in; the next sign-out purges.
    scope.releasePractice("ken");
    expect(scope.practiceHeld("ken")).toBe(false);
    scope.clearAccount("ken");
    expect(storage.dump()[u("tentacle.history.v1")]).toBeUndefined();
    expect(cleared.at(-1)).toEqual(["ken", false]);
  });

  it("is per account: another account's purge is untouched by ken's hold", () => {
    const storage = memStorage({
      [u("tentacle.history.v1")]: "[1]",
      [`tentacle.history.v1${scopeSuffix("gus")}`]: "[2]",
    });
    const scope = createScopeManager(storage);
    scope.holdPractice("ken", "2026-01-01T00:00:00Z");
    scope.clearAccount("gus");
    expect(storage.dump()[`tentacle.history.v1${scopeSuffix("gus")}`]).toBeUndefined();
    expect(storage.dump()[u("tentacle.history.v1")]).toBe("[1]");
  });

  it("is for one REGISTRATION of the name: a recycled handle does not inherit it", () => {
    const storage = memStorage({ [u("tentacle.history.v1")]: "[1]", [u("tentacle.studio.v1")]: "{}" });
    const scope = createScopeManager(storage);
    const cleared: Array<[string, boolean]> = [];
    scope.register({
      keys: [],
      reload: () => {},
      absorbAnon: () => {},
      clearAccount: (username: string, keep: boolean) => void cleared.push([username, keep]),
    } as never);
    scope.holdPractice("ken", "2026-01-01T00:00:00Z");

    // The same account signing back in finds its practice waiting.
    scope.settleHold("ken", "2026-01-01T00:00:00Z");
    expect(scope.practiceHeld("ken")).toBe(true);
    expect(storage.dump()[u("tentacle.history.v1")]).toBe("[1]");
    expect(cleared).toEqual([]);

    // Someone who registered the handle later is not that account.
    scope.settleHold("ken", "2026-09-01T00:00:00Z");
    expect(scope.practiceHeld("ken")).toBe(false);
    expect(storage.dump()[u("tentacle.history.v1")]).toBeUndefined();
    expect(storage.dump()[u("tentacle.studio.v1")]).toBeUndefined();
    expect(cleared).toEqual([["ken", false]]);
  });

  it("gives a hold written before the stamp existed the benefit of the doubt", () => {
    const storage = memStorage({
      [u("tentacle.history.v1")]: "[1]",
      [`tentacle.practice.hold.v1${scopeSuffix("ken")}`]: "1",
    });
    const scope = createScopeManager(storage);
    scope.settleHold("ken", "2026-09-01T00:00:00Z");
    expect(scope.practiceHeld("ken")).toBe(true);
    expect(storage.dump()[u("tentacle.history.v1")]).toBe("[1]");
  });

  it("follows a rename, so the next sign-out still keeps what it protects", () => {
    const storage = memStorage({ [u("tentacle.history.v1")]: "[1]" });
    const scope = createScopeManager(storage);
    scope.holdPractice("ken", "2026-01-01T00:00:00Z");
    scope.rename("ken", "kenji");
    expect(scope.practiceHeld("ken")).toBe(false);
    expect(scope.practiceHeld("kenji")).toBe(true);
    scope.clearAccount("kenji");
    expect(storage.dump()[`tentacle.history.v1${scopeSuffix("kenji")}`]).toBe("[1]");
  });
});

describe("a library hold survives the sign-out purge", () => {
  const u = (base: string) => `${base}${scopeSuffix("ken")}`;
  const shelf = () => ({
    [u("tentacle.library.folders")]: "[]",
    [u("tentacle.library.titles")]: "{}",
    [u("tentacle.generatedSheets")]: "[]",
    [u("tentacle.library.shelf.v1")]: "{}",
    [u("tentacle.imports.held")]: "[]",
    [u("tentacle.history.v1")]: "[1]",
    [u("tentacle.lessons.v1")]: "[]",
  });

  it("keeps the shelf buckets, and only those, while the hold is set", () => {
    const storage = memStorage(shelf());
    const scope = createScopeManager(storage);
    scope.holdLibrary("ken", "2026-01-01T00:00:00Z");
    expect(scope.libraryHeld("ken")).toBe(true);
    scope.clearAccount("ken");
    const left = storage.dump();
    // The shelf the server has not taken stays, under ken's own scope…
    expect(left[u("tentacle.library.folders")]).toBe("[]");
    expect(left[u("tentacle.library.titles")]).toBe("{}");
    expect(left[u("tentacle.generatedSheets")]).toBe("[]");
    expect(left[u("tentacle.library.shelf.v1")]).toBe("{}");
    expect(left[u("tentacle.imports.held")]).toBe("[]");
    // …and the practice, which was not held, goes as before.
    expect(left[u("tentacle.history.v1")]).toBeUndefined();
    expect(left[u("tentacle.lessons.v1")]).toBeUndefined();

    scope.releaseLibrary("ken");
    expect(scope.libraryHeld("ken")).toBe(false);
    scope.clearAccount("ken");
    expect(storage.dump()[u("tentacle.library.folders")]).toBeUndefined();
  });

  it("is independent of the practice hold: each keeps its own buckets", () => {
    const storage = memStorage(shelf());
    const scope = createScopeManager(storage);
    scope.holdPractice("ken", "2026-01-01T00:00:00Z");
    scope.clearAccount("ken");
    expect(storage.dump()[u("tentacle.history.v1")]).toBe("[1]");
    expect(storage.dump()[u("tentacle.library.folders")]).toBeUndefined();
  });

  it("is for one REGISTRATION of the name: a recycled handle does not inherit it", () => {
    const storage = memStorage(shelf());
    const scope = createScopeManager(storage);
    scope.holdLibrary("ken", "2026-01-01T00:00:00Z");
    scope.settleHold("ken", "2026-01-01T00:00:00Z");
    expect(scope.libraryHeld("ken")).toBe(true);
    expect(storage.dump()[u("tentacle.library.folders")]).toBe("[]");
    scope.settleHold("ken", "2026-09-01T00:00:00Z");
    expect(scope.libraryHeld("ken")).toBe(false);
    expect(storage.dump()[u("tentacle.library.folders")]).toBeUndefined();
    expect(storage.dump()[u("tentacle.imports.held")]).toBeUndefined();
  });

  it("follows a rename", () => {
    const storage = memStorage(shelf());
    const scope = createScopeManager(storage);
    scope.holdLibrary("ken", "2026-01-01T00:00:00Z");
    scope.rename("ken", "kenji");
    expect(scope.libraryHeld("ken")).toBe(false);
    expect(scope.libraryHeld("kenji")).toBe(true);
    scope.clearAccount("kenji");
    expect(storage.dump()[`tentacle.library.folders${scopeSuffix("kenji")}`]).toBe("[]");
  });
});
