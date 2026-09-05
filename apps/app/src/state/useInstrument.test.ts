import { beforeEach, describe, expect, it, vi } from "vitest";
import { instrumentSpec, loadInstrument, useInstrument } from "./useInstrument.ts";
import { accountScope } from "./accountScope.ts";

// The store's guarded localStorage no-ops under the node test env, and the
// instrument is ACCOUNT-scoped — so the storage has to exist before accountScope is
// imported, or the scope manager builds itself storage-less and every key stays
// bare. vi.hoisted runs ahead of the imports above, which is the only place that
// can happen.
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
  accountScope.switchTo(null);
  store.clear();
  useInstrument.setState({ id: "violin", instrument: instrumentSpec("violin") });
});

describe("useInstrument", () => {
  it("defaults to violin and round-trips a choice", () => {
    expect(loadInstrument()).toBe("violin");
    useInstrument.getState().setInstrument("cello");
    expect(useInstrument.getState().instrument.clef).toBe("bass");
    expect(loadInstrument()).toBe("cello");
  });

  it("ignores an unknown id", () => {
    useInstrument.getState().setInstrument("kazoo" as never);
    expect(useInstrument.getState().id).toBe("violin");
  });
});

describe("useInstrument — one player's instrument, not the device's", () => {
  it("keeps each account's instrument to itself", () => {
    accountScope.switchTo("ken");
    useInstrument.getState().setInstrument("cello");

    accountScope.switchTo(null); // sign out
    accountScope.switchTo("sam"); // the next student on a shared iPad

    // Onboarding is a device flag, so sam is never asked — and used to inherit the
    // cello's clef, range checks and open-string drills.
    expect(useInstrument.getState().id).toBe("violin");
  });

  it("carries an instrument picked before signing in into the account", () => {
    useInstrument.getState().setInstrument("viola"); // onboarding runs signed out
    accountScope.switchTo("ken");

    expect(useInstrument.getState().id).toBe("viola");
    expect(store.get("tentacle.instrument")).toBeUndefined(); // absorbed, not left behind
  });

  it("never over an instrument the account already chose", () => {
    accountScope.switchTo("ken");
    useInstrument.getState().setInstrument("bass");
    accountScope.switchTo(null);
    useInstrument.getState().setInstrument("viola"); // someone else, signed out

    accountScope.switchTo("ken");
    expect(useInstrument.getState().id).toBe("bass");
  });

  it("goes with the account on a sign-out purge", () => {
    accountScope.switchTo("ken");
    useInstrument.getState().setInstrument("cello");
    accountScope.switchTo(null);
    accountScope.clearAccount("ken");

    accountScope.switchTo("ken");
    expect(useInstrument.getState().id).toBe("violin");
  });
});
