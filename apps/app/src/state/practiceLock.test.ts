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
