import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { getTokenSync, getToken, setToken, clearToken, SIGNED_IN_KEY } from "./secureToken.ts";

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
    expect(mem.get(SIGNED_IN_KEY)).toBe("1");
    await clearToken();
    expect(await getToken()).toBeNull();
    expect(mem.has(SIGNED_IN_KEY)).toBe(false);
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

  /** A Keychain: a map behind a proxy shaped like the real plugin. `getItem` can
   *  be made to fail, for the read-error path. */
  function nativeMocks(initial: Record<string, string> = {}, opts: { readFails?: boolean } = {}) {
    const keychain = new Map<string, string>(Object.entries(initial));
    const calls = {
      getItem: vi.fn((key: string) =>
        opts.readFails
          ? Promise.reject(new Error("errSecInteractionNotAllowed"))
          : Promise.resolve(keychain.has(key) ? keychain.get(key)! : null),
      ),
      setItem: vi.fn((key: string, value: string) => {
        keychain.set(key, value);
        return Promise.resolve();
      }),
      removeItem: vi.fn((key: string) => {
        keychain.delete(key);
        return Promise.resolve();
      }),
    };
    const store = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "setItem") return calls.setItem;
          if (prop === "removeItem") return calls.removeItem;
          if (prop === "getItem") return calls.getItem;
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
    return { calls, keychain };
  }

  /** Resolves "HUNG" rather than hanging the suite, so a deadlock reads as a
   *  failed assertion instead of a timeout. */
  function settled<T>(p: Promise<T>): Promise<T | "HUNG"> {
    return Promise.race([p, new Promise<"HUNG">((r) => setTimeout(() => r("HUNG"), 250))]);
  }

  it("actually writes the token to the Keychain", async () => {
    const { calls } = nativeMocks();
    const mod = await import("./secureToken.ts");
    expect(await settled(mod.setToken("tok-native"))).not.toBe("HUNG");
    expect(calls.setItem).toHaveBeenCalledWith("tentacle.token", "tok-native");
  });

  it("reads the Keychain rather than falling back on a hang", async () => {
    nativeMocks({ "tentacle.token": "from-keychain" });
    const mod = await import("./secureToken.ts");
    expect(await settled(mod.getToken())).toBe("from-keychain");
  });

  it("clears the Keychain on sign-out", async () => {
    const { calls } = nativeMocks();
    const mod = await import("./secureToken.ts");
    expect(await settled(mod.clearToken())).not.toBe("HUNG");
    expect(calls.removeItem).toHaveBeenCalledWith("tentacle.token");
  });

  // The token is a secret and web storage is not a secure store: it is app-private
  // but unencrypted, and it rides into device backups. The Keychain is the only
  // copy; web storage keeps just a marker saying that someone is signed in.
  it("keeps the token OUT of web storage, and puts up only the signed-in marker", async () => {
    nativeMocks();
    const mod = await import("./secureToken.ts");
    await mod.setToken("tok-native");
    expect(mem.get("tentacle.token")).toBeUndefined();
    expect([...mem.values()]).not.toContain("tok-native");
    expect(mem.get(mod.SIGNED_IN_KEY)).toBe("1");
    // …and never reads one from there either: the synchronous seed is web-only.
    mem.set("tentacle.token", "planted");
    expect(mod.getTokenSync()).toBeNull();
  });

  it("drops the marker with the token", async () => {
    nativeMocks();
    const mod = await import("./secureToken.ts");
    await mod.setToken("tok-native");
    await mod.clearToken();
    expect(mem.has(mod.SIGNED_IN_KEY)).toBe(false);
  });

  // Every early reader — the api client's authToken(), the sync restores, push —
  // fires in the same first milliseconds of boot. One Keychain read serves them
  // all, and none of them mistakes "not yet" for "signed out".
  it("queues concurrent readers behind ONE Keychain read", async () => {
    const { calls } = nativeMocks({ "tentacle.token": "from-keychain" });
    const mod = await import("./secureToken.ts");
    const answers = await Promise.all([mod.getToken(), mod.getToken(), mod.getToken()]);
    expect(answers).toEqual(["from-keychain", "from-keychain", "from-keychain"]);
    expect(calls.getItem).toHaveBeenCalledTimes(1);
    // Settled: a later caller does not go back to the Keychain either.
    expect(await mod.getToken()).toBe("from-keychain");
    expect(calls.getItem).toHaveBeenCalledTimes(1);
  });

  it("a fresh sign-in is the answer at once, ahead of the Keychain confirming", async () => {
    nativeMocks();
    const mod = await import("./secureToken.ts");
    const write = mod.setToken("typed-in");
    expect(await mod.getToken()).toBe("typed-in");
    expect(await write).toBe(true);
  });

  // A read that fails must not leave the door open for a later one to succeed:
  // the shell has already decided "signed out" from the null, and a retry that
  // found the token would quietly put a bearer header on requests from a screen
  // that says nobody is here. The item stays in the Keychain for the next launch.
  it("settles a failed read as signed out for the whole run, without wiping the Keychain", async () => {
    const { calls, keychain } = nativeMocks({ "tentacle.token": "unreadable-now" }, { readFails: true });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const mod = await import("./secureToken.ts");
    expect(await settled(mod.getToken())).toBeNull();
    expect(await mod.getToken()).toBeNull();
    expect(calls.getItem).toHaveBeenCalledTimes(1);
    expect(keychain.get("tentacle.token")).toBe("unreadable-now");
    expect(calls.removeItem).not.toHaveBeenCalled();
  });

  describe("migrateLegacyToken — retiring the localStorage mirror", () => {
    it("deletes the mirror every install from before this change still has", async () => {
      const { keychain } = nativeMocks({ "tentacle.token": "in-keychain" });
      mem.set("tentacle.token", "in-keychain");
      const mod = await import("./secureToken.ts");
      await mod.migrateLegacyToken();
      expect(mem.has("tentacle.token")).toBe(false);
      expect(keychain.get("tentacle.token")).toBe("in-keychain");
      expect(await mod.getToken()).toBe("in-keychain");
    });

    it("lifts the mirror into an EMPTY Keychain first, so a broken-write-era session survives", async () => {
      // Signed in while the Keychain write silently never happened: the whole
      // session is in the mirror. Deleting it without a copy signs them out.
      const { keychain } = nativeMocks();
      mem.set("tentacle.token", "mirror-only");
      const mod = await import("./secureToken.ts");
      await mod.migrateLegacyToken();
      expect(mem.has("tentacle.token")).toBe(false);
      expect(keychain.get("tentacle.token")).toBe("mirror-only");
      expect(await mod.getToken()).toBe("mirror-only");
      expect(mem.get(mod.SIGNED_IN_KEY)).toBe("1");
    });

    it("prefers what the Keychain holds over a stale mirror", async () => {
      const { keychain } = nativeMocks({ "tentacle.token": "current" });
      mem.set("tentacle.token", "older");
      const mod = await import("./secureToken.ts");
      await mod.migrateLegacyToken();
      expect(keychain.get("tentacle.token")).toBe("current");
      expect(await mod.getToken()).toBe("current");
      expect(mem.has("tentacle.token")).toBe(false);
    });
  });

  // The boot marker is what the synchronous boot path renders the signed-in shell
  // from. An install from before the marker existed has a mirror instead, and must
  // not see the sign-in screen for one launch just because it updated.
  describe("bootSignedIn", () => {
    it("reads the marker", async () => {
      nativeMocks();
      const mod = await import("./secureToken.ts");
      expect(mod.bootSignedIn()).toBe(false);
      mem.set(mod.SIGNED_IN_KEY, "1");
      expect(mod.bootSignedIn()).toBe(true);
      mod.clearSignedInMarker();
      expect(mod.bootSignedIn()).toBe(false);
    });

    it("accepts a pre-marker install's mirror as the same belief", async () => {
      nativeMocks();
      const mod = await import("./secureToken.ts");
      mem.set("tentacle.token", "mirror");
      expect(mod.bootSignedIn()).toBe(true);
    });
  });
});
