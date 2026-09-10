import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { getTokenSync, getToken, setToken, clearToken } from "./secureToken.ts";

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
    expect(getTokenSync()).toBeNull();
  });

  it("migrates an existing token out of the legacy {token,user} blob", () => {
    mem.set("tentacle.community.v1", JSON.stringify({ token: "abc123", user: { username: "ken" } }));
    expect(getTokenSync()).toBe("abc123");
    // and it's copied forward to the dedicated key
    expect(mem.get("tentacle.token")).toBe("abc123");
  });

  it("set / get / clear round-trips", async () => {
    await setToken("tok-xyz");
    expect(await getToken()).toBe("tok-xyz");
    expect(getTokenSync()).toBe("tok-xyz");
    await clearToken();
    expect(await getToken()).toBeNull();
  });
});

/**
 * The native path, against a plugin proxy shaped like Capacitor's real one.
 *
 * Capacitor's registerPlugin answers EVERY property with a method wrapper — it
 * special-cases only $$typeof, toJSON, addListener and removeListener, so `then`
 * gets one too and the plugin is itself a thenable. `secure()` returned it from
 * an async function, which made the promise machinery assimilate it: it calls
 * plugin.then(resolve, reject), the wrapper never calls either callback, and the
 * await never settles. That is the hang the 1.5s race in getToken() was added to
 * survive — and why setToken/clearToken, which have no race, never reached the
 * Keychain at all.
 */
describe("secureToken (native path)", () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  function nativeMocks() {
    const calls = {
      setItem: vi.fn(() => Promise.resolve()),
      removeItem: vi.fn(() => Promise.resolve()),
    };
    const store = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "setItem") return calls.setItem;
          if (prop === "removeItem") return calls.removeItem;
          if (prop === "getItem") return () => Promise.resolve("from-keychain");
          // Everything else — `then` above all — is a wrapper that never settles.
          return () => new Promise(() => {});
        },
      },
    );
    vi.doMock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
    vi.doMock("@aparajita/capacitor-secure-storage", () => ({ SecureStorage: store }));
    // The file is also imported statically at the top of this suite, so without
    // this the dynamic import below hands back that cached (web-path) instance.
    vi.resetModules();
    return calls;
  }

  /** Resolves "HUNG" rather than hanging the suite, so a deadlock reads as a
   *  failed assertion instead of a timeout. */
  function settled<T>(p: Promise<T>): Promise<T | "HUNG"> {
    return Promise.race([p, new Promise<"HUNG">((r) => setTimeout(() => r("HUNG"), 250))]);
  }

  it("actually writes the token to the Keychain", async () => {
    const calls = nativeMocks();
    const mod = await import("./secureToken.ts");
    expect(await settled(mod.setToken("tok-native"))).not.toBe("HUNG");
    expect(calls.setItem).toHaveBeenCalledWith("tentacle.token", "tok-native");
  });

  it("reads the Keychain rather than falling back on a hang", async () => {
    nativeMocks();
    const mod = await import("./secureToken.ts");
    expect(await settled(mod.getToken())).toBe("from-keychain");
  });

  it("clears the Keychain on sign-out", async () => {
    const calls = nativeMocks();
    const mod = await import("./secureToken.ts");
    expect(await settled(mod.clearToken())).not.toBe("HUNG");
    expect(calls.removeItem).toHaveBeenCalledWith("tentacle.token");
  });
});
