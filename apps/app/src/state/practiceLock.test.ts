import { afterEach, describe, expect, it, vi } from "vitest";

// practiceLock caches the plugin at module scope, so each case mocks
// @capacitor/core then imports the module fresh (mirrors audioRoute.test).
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

describe("practiceLock registration", () => {
  it("registers the native plugin exactly once, even under concurrent first-callers", async () => {
    // The bug: get() was async with an `await import(...)` between its
    // "not registered yet" check and the assignment, so several callers racing at
    // mount (isLocked + onLockChange, then begin/guided-access) each registered the
    // plugin — Capacitor then warns "already registered" on every call after the
    // first. Fire the public API concurrently; registerPlugin must run once.
    const registerPlugin = vi.fn(() => ({
      isLocked: () => Promise.resolve({ locked: false }),
      addListener: () => Promise.resolve({ remove: () => {} }),
      beginAssessment: () => Promise.resolve({ success: false }),
      requestGuidedAccess: () => Promise.resolve({ success: false }),
      endAssessment: () => Promise.resolve(),
    }));
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin,
    }));

    const mod = await import("./practiceLock.ts");
    // The exact fan-out useSessionLock triggers on mount + activation.
    await Promise.all([
      mod.isLocked(),
      Promise.resolve(mod.onLockChange(() => {})),
      mod.beginAssessmentLock(),
      mod.requestGuidedAccess(true),
      mod.isLocked(),
    ]);

    expect(registerPlugin).toHaveBeenCalledTimes(1);
  });

  it("does not let the promise machinery mistake the plugin for a thenable", async () => {
    // Capacitor's proxy answers EVERY property with a method wrapper, and the
    // four it special-cases ($$typeof, toJSON, addListener, removeListener) do
    // not include `then`. Returning the plugin from inside a .then() therefore
    // has the promise assimilate it: it calls plugin.then(resolve, reject),
    // which dispatches a "then" call at a native side that has no such method.
    // The rejection takes the bridge down for the whole session — isLocked()
    // false forever, beginAssessment() false forever — which reads exactly like
    // the missing entitlement it was always blamed on.
    const proxy = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "isLocked") return () => Promise.resolve({ locked: true });
          if (prop === "beginAssessment") return () => Promise.resolve({ success: true });
          return () => {
            throw new Error(`"PracticeLock.${String(prop)}()" is not implemented on ios`);
          };
        },
      },
    );
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin: () => proxy,
    }));
    const mod = await import("./practiceLock.ts");
    expect(await mod.isLocked()).toBe(true);
    expect(await mod.beginAssessmentLock()).toBe(true);
  });

  it("is a safe no-op off iOS (never registers)", async () => {
    const registerPlugin = vi.fn();
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "web" },
      registerPlugin,
    }));
    const mod = await import("./practiceLock.ts");
    expect(await mod.isLocked()).toBe(false);
    expect(await mod.beginAssessmentLock()).toBe(false);
    expect(registerPlugin).not.toHaveBeenCalled();
  });
});
