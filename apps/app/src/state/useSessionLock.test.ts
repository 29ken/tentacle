/**
 * The shield setting reads its own storage at module load, so every case here
 * seeds localStorage and re-imports the module. The stub is torn down after
 * each test — a leaked one outlives the file and quietly changes what every
 * later `canStore()` in the run believes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShieldMode } from "./useSessionLock.ts";

function seedStorage(seed: Record<string, string>): Map<string, string> {
  const map = new Map(Object.entries(seed));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  });
  return map;
}

/** A store built fresh against `seed`, plus the storage it reads and writes. */
async function freshStore(seed: Record<string, string>) {
  const storage = seedStorage(seed);
  vi.resetModules();
  const { useSessionLock } = await import("./useSessionLock.ts");
  return { store: useSessionLock, storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("shield setting", () => {
  it("starts off when nothing has ever been set", async () => {
    const { store } = await freshStore({});
    expect(store.getState().shield).toBe("off");
    expect(store.getState().lockDuringPractice).toBe(false);
  });

  it("inherits a player who already had 'Lock into practice' on", async () => {
    const { store } = await freshStore({ "tentacle.sessionlock": "1" });
    expect(store.getState().shield).toBe("lock");
    expect(store.getState().lockDuringPractice).toBe(true);
  });

  it("leaves everyone else opted out of the notification", async () => {
    const { store } = await freshStore({ "tentacle.sessionlock": "0" });
    expect(store.getState().shield).toBe("off");
  });

  it("prefers the level over the boolean it was migrated from", async () => {
    const { store } = await freshStore({
      "tentacle.studio.shield": "nudge",
      "tentacle.sessionlock": "1",
    });
    expect(store.getState().shield).toBe("nudge");
    expect(store.getState().lockDuringPractice).toBe(false);
  });

  it("ignores a stored value that isn't a level", async () => {
    const { store } = await freshStore({ "tentacle.studio.shield": "sometimes" });
    expect(store.getState().shield).toBe("off");
  });

  it("keeps the old boolean honest, so a rollback can't lock a nudge-only phone", async () => {
    const { store, storage } = await freshStore({ "tentacle.sessionlock": "1" });
    store.getState().setShield("nudge");
    expect(storage.get("tentacle.studio.shield")).toBe("nudge");
    expect(storage.get("tentacle.sessionlock")).toBe("0");
  });

  it("persists the level and the derived boolean together", async () => {
    const { store, storage } = await freshStore({});
    for (const mode of ["lock", "nudge", "off"] as ShieldMode[]) {
      store.getState().setShield(mode);
      expect(store.getState().shield).toBe(mode);
      expect(store.getState().lockDuringPractice).toBe(mode === "lock");
      expect(storage.get("tentacle.studio.shield")).toBe(mode);
    }
  });
});
