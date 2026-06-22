import { afterEach, describe, expect, it, vi } from "vitest";

// detectAudioRoute caches the resolved plugin at module scope, so each case mocks
// @capacitor/core then imports the module fresh.
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

describe("detectAudioRoute", () => {
  it("returns null off iOS (web falls back to the heuristic)", async () => {
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "web" },
      registerPlugin: vi.fn(),
    }));
    const { detectAudioRoute } = await import("./audioRoute.ts");
    expect(await detectAudioRoute()).toBeNull();
  });

  it("returns the native route on iOS", async () => {
    const check = vi.fn().mockResolvedValue({ external: true, port: "Headphones", name: "Wired" });
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin: () => ({ check }),
    }));
    const { detectAudioRoute } = await import("./audioRoute.ts");
    expect(await detectAudioRoute()).toEqual({ external: true, port: "Headphones", name: "Wired" });
  });

  it("returns null if the native call throws", async () => {
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { getPlatform: () => "ios" },
      registerPlugin: () => ({ check: () => Promise.reject(new Error("nope")) }),
    }));
    const { detectAudioRoute } = await import("./audioRoute.ts");
    expect(await detectAudioRoute()).toBeNull();
  });
});
