/**
 * The native adapter, against a plugin proxy shaped like Capacitor's real one.
 *
 * Capacitor's registerPlugin answers EVERY property with a method wrapper — it
 * special-cases only $$typeof, toJSON, addListener and removeListener, so `then`
 * gets one too and the plugin is itself a thenable. The adapter used to return
 * it from an async function, which made the promise machinery assimilate it:
 * plugin.then(resolve, reject) is a wrapper that never calls either callback,
 * so the await never settled. Every export is fire-and-forget, so on a device
 * no reminder was ever scheduled and the permission prompt never appeared,
 * while the web build (plugin null) passed every test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

function nativeMocks(display: "granted" | "denied" | "prompt" = "granted") {
  const calls = {
    schedule: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
    requestPermissions: vi.fn(() => Promise.resolve({ display: "granted" })),
  };
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "schedule") return calls.schedule;
        if (prop === "cancel") return calls.cancel;
        if (prop === "checkPermissions") return () => Promise.resolve({ display });
        if (prop === "requestPermissions") return calls.requestPermissions;
        // Everything else — `then` above all — is a wrapper that never settles.
        return () => new Promise(() => {});
      },
    },
  );
  vi.doMock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
  vi.doMock("@capacitor/local-notifications", () => ({ LocalNotifications: proxy }));
  return calls;
}

/** Resolves "HUNG" rather than hanging the suite, so a deadlock reads as a
 *  failed assertion instead of a timeout. */
function settled<T>(p: Promise<T>): Promise<T | "HUNG"> {
  return Promise.race([p, new Promise<"HUNG">((r) => setTimeout(() => r("HUNG"), 250))]);
}

describe("localNotifications (native path)", () => {
  it("actually asks the OS for permission", async () => {
    const calls = nativeMocks("prompt");
    const mod = await import("./localNotifications.ts");
    expect(await settled(mod.ensurePermission())).toBe(true);
    expect(calls.requestPermissions).toHaveBeenCalledTimes(1);
  });

  it("actually schedules the plan", async () => {
    const calls = nativeMocks();
    const mod = await import("./localNotifications.ts");
    const at = new Date(Date.now() + 60_000);
    const done = mod.applyPlan([{ id: 1001, kind: "practice", title: "t", body: "b", at }]);
    expect(await settled(done)).not.toBe("HUNG");
    expect(calls.cancel).toHaveBeenCalledTimes(1);
    expect(calls.schedule).toHaveBeenCalledTimes(1);
  });

  it("still clears the old plan when the new one is empty", async () => {
    const calls = nativeMocks();
    const mod = await import("./localNotifications.ts");
    expect(await settled(mod.applyPlan([]))).not.toBe("HUNG");
    expect(calls.cancel).toHaveBeenCalledTimes(1);
    expect(calls.schedule).not.toHaveBeenCalled();
  });
});
