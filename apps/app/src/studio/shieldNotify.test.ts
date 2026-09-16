/**
 * The shield nudge on a device, against a plugin proxy shaped like Capacitor's
 * real one.
 *
 * Capacitor's registerPlugin answers EVERY property with a method wrapper — it
 * special-cases only $$typeof, toJSON, addListener and removeListener, so `then`
 * gets one too and the plugin is itself a thenable. The adapter used to return
 * it from an async function, which made the promise machinery assimilate it:
 * plugin.then(resolve, reject) is a wrapper that never calls either callback,
 * so the await never settled. Both exports are fire-and-forget, so the nudge was
 * simply never armed on a phone while the web build passed every test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

function nativeMocks() {
  const calls = {
    schedule: vi.fn((_opts: unknown) => Promise.resolve()),
    cancel: vi.fn((_opts: unknown) => Promise.resolve()),
  };
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "schedule") return calls.schedule;
        if (prop === "cancel") return calls.cancel;
        // Everything else — `then` above all — is a wrapper that never settles.
        return () => new Promise(() => {});
      },
    },
  );
  vi.doMock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
  vi.doMock("@capacitor/local-notifications", () => ({ LocalNotifications: proxy }));
  vi.doMock("../notifications/localNotifications.ts", () => ({
    ensurePermission: () => Promise.resolve(true),
  }));
  return calls;
}

/** Resolves "HUNG" rather than hanging the suite, so a deadlock reads as a
 *  failed assertion instead of a timeout. */
function settled<T>(p: Promise<T>): Promise<T | "HUNG"> {
  return Promise.race([p, new Promise<"HUNG">((r) => setTimeout(() => r("HUNG"), 250))]);
}

describe("shieldNotify (native path)", () => {
  it("actually arms the nudge with the OS", async () => {
    const calls = nativeMocks();
    const mod = await import("./shieldNotify.ts");
    expect(await settled(mod.scheduleNudge(Date.now() + 60_000))).not.toBe("HUNG");
    expect(calls.schedule).toHaveBeenCalledTimes(1);
    const arg = calls.schedule.mock.calls[0]![0] as unknown as {
      notifications: { id: number }[];
    };
    expect(arg.notifications[0]!.id).toBe(mod.SHIELD_NUDGE_ID);
  });

  it("actually disarms it", async () => {
    const calls = nativeMocks();
    const mod = await import("./shieldNotify.ts");
    expect(await settled(mod.cancelNudge())).not.toBe("HUNG");
    expect(calls.cancel).toHaveBeenCalledWith({ notifications: [{ id: mod.SHIELD_NUDGE_ID }] });
  });
});
