/**
 * The bridge caches the plugin at module scope, so each case mocks
 * @capacitor/core and imports it fresh (mirrors practiceLock.test).
 *
 * What matters here is the failure shape, not the happy path: three quite
 * different builds — not iOS, a native side older than the plugin, and one
 * without the Family Controls entitlement — must all come back as a quiet
 * "can't", because the UI's whole decision is whether to offer this at all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

describe("appShield bridge", () => {
  it("never touches Capacitor off iOS", async () => {
    const registerPlugin = vi.fn();
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "web" },
      registerPlugin,
    }));
    const mod = await import("./appShield.ts");
    expect(await mod.shieldStatus()).toEqual({ available: false, authorized: false, count: 0 });
    expect(await mod.raiseShield()).toBe(false);
    expect(await mod.pickShieldedApps()).toBe(0);
    await mod.dropShield(); // must not throw
    expect(registerPlugin).not.toHaveBeenCalled();
  });

  it("reads a build that can shield", async () => {
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin: () => ({
        status: () => Promise.resolve({ available: true, authorized: true, count: 12 }),
        shield: () => Promise.resolve({ shielded: true }),
        pick: () => Promise.resolve({ count: 12 }),
        unshield: () => Promise.resolve(),
        authorize: () => Promise.resolve({ authorized: true }),
      }),
    }));
    const mod = await import("./appShield.ts");
    expect(await mod.shieldStatus()).toEqual({ available: true, authorized: true, count: 12 });
    expect(await mod.raiseShield()).toBe(true);
  });

  it("treats a native side that has no such plugin as unavailable", async () => {
    // registerPlugin always returns a proxy — a missing native plugin only
    // rejects when a method is actually called, which is the case this covers.
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin: () => ({
        status: () => Promise.reject(new Error('"AppShield" plugin is not implemented on ios')),
        shield: () => Promise.reject(new Error("nope")),
        pick: () => Promise.reject(new Error("nope")),
        unshield: () => Promise.reject(new Error("nope")),
        authorize: () => Promise.reject(new Error("nope")),
      }),
    }));
    const mod = await import("./appShield.ts");
    expect(await mod.shieldStatus()).toEqual({ available: false, authorized: false, count: 0 });
    expect(await mod.raiseShield()).toBe(false);
    expect(await mod.authorizeShield()).toEqual({ authorized: false });
    await mod.dropShield(); // the session's cleanup calls this unconditionally
  });

  it("reports the reason authorization failed instead of throwing", async () => {
    // The overwhelmingly likely reason is a build without the entitlement, and
    // that is a sentence for the UI, not an exception.
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin: () => ({
        authorize: () =>
          Promise.resolve({ authorized: false, error: "Family Controls not available" }),
      }),
    }));
    const mod = await import("./appShield.ts");
    expect(await mod.authorizeShield()).toEqual({
      authorized: false,
      error: "Family Controls not available",
    });
  });

  it("does not let the promise machinery mistake the plugin for a thenable", async () => {
    // Capacitor's proxy answers EVERY property with a method wrapper — it
    // special-cases only $$typeof, toJSON, addListener and removeListener, and
    // `then` is not among them. So a plugin returned from *inside* a .then()
    // gets assimilated: the promise calls proxy.then(resolve, reject), which
    // dispatches a "then" call at the native side, which has no such method.
    // On a device that rejects and the whole bridge goes dark — every method
    // reporting "unavailable" forever, which looks exactly like a build without
    // the entitlement. This proxy is the real one's shape.
    const proxy = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "status") {
            return () => Promise.resolve({ available: true, authorized: true, count: 3 });
          }
          return () => {
            throw new Error(`"AppShield.${String(prop)}()" is not implemented on ios`);
          };
        },
      },
    );
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin: () => proxy,
    }));
    const mod = await import("./appShield.ts");
    expect(await mod.shieldStatus()).toEqual({ available: true, authorized: true, count: 3 });
  });

  it("registers the plugin once under the fan-out a session start causes", async () => {
    const registerPlugin = vi.fn(() => ({
      status: () => Promise.resolve({ available: true, authorized: true, count: 1 }),
      shield: () => Promise.resolve({ shielded: true }),
      unshield: () => Promise.resolve(),
      pick: () => Promise.resolve({ count: 1 }),
      authorize: () => Promise.resolve({ authorized: true }),
    }));
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin,
    }));
    const mod = await import("./appShield.ts");
    await Promise.all([
      mod.shieldStatus(),
      mod.raiseShield(),
      mod.shieldStatus(),
      mod.dropShield(),
    ]);
    expect(registerPlugin).toHaveBeenCalledTimes(1);
  });
});
