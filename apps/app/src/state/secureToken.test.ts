import { describe, it, expect, beforeEach, vi } from "vitest";
import { getTokenSyncWeb, getToken, setToken, clearToken } from "./secureToken.ts";

// In vitest, Capacitor.isNativePlatform() is false → every call uses the web
// (localStorage) path. We back localStorage with an in-memory map.
const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  });
});

describe("secureToken (web path)", () => {
  it("returns null when nothing is stored", () => {
    expect(getTokenSyncWeb()).toBeNull();
  });

  it("migrates an existing token out of the legacy {token,user} blob", () => {
    mem.set("tentacle.community.v1", JSON.stringify({ token: "abc123", user: { username: "ken" } }));
    expect(getTokenSyncWeb()).toBe("abc123");
    // and it's copied forward to the dedicated key
    expect(mem.get("tentacle.token")).toBe("abc123");
  });

  it("set / get / clear round-trips", async () => {
    await setToken("tok-xyz");
    expect(await getToken()).toBe("tok-xyz");
    expect(getTokenSyncWeb()).toBe("tok-xyz");
    await clearToken();
    expect(await getToken()).toBeNull();
  });
});
