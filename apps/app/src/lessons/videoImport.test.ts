import { afterEach, describe, expect, it, vi } from "vitest";

// videoImport caches the resolved plugin at module scope, so each case mocks
// @capacitor/core then imports the module fresh (same pattern as audioRoute).
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function mockCore(opts: {
  platform: string;
  available?: boolean;
  plugin?: Record<string, unknown>;
}) {
  vi.doMock("@capacitor/core", () => ({
    Capacitor: {
      getPlatform: () => opts.platform,
      isPluginAvailable: () => opts.available ?? false,
      convertFileSrc: (p: string) => `capacitor://localhost/_capacitor_file_${p}`,
    },
    registerPlugin: () => opts.plugin ?? {},
  }));
}

describe("videoImportAvailable", () => {
  it("is false off iOS", async () => {
    mockCore({ platform: "web" });
    const { videoImportAvailable } = await import("./videoImport.ts");
    expect(await videoImportAvailable()).toBe(false);
  });

  it("is false on iOS when the native build lacks the plugin", async () => {
    mockCore({ platform: "ios", available: false });
    const { videoImportAvailable } = await import("./videoImport.ts");
    expect(await videoImportAvailable()).toBe(false);
  });

  it("is true on iOS with the plugin registered", async () => {
    mockCore({ platform: "ios", available: true, plugin: {} });
    const { videoImportAvailable } = await import("./videoImport.ts");
    expect(await videoImportAvailable()).toBe(true);
  });
});

describe("pickVideoAudio", () => {
  it("returns 'cancelled' when the picker is dismissed, and detaches the listener", async () => {
    const remove = vi.fn();
    mockCore({
      platform: "ios",
      available: true,
      plugin: {
        addListener: vi.fn().mockResolvedValue({ remove }),
        pickAndExtract: vi.fn().mockResolvedValue({ cancelled: true }),
      },
    });
    const { pickVideoAudio } = await import("./videoImport.ts");
    expect(await pickVideoAudio(() => {})).toBe("cancelled");
    expect(remove).toHaveBeenCalled();
  });

  it("fetches the extracted m4a as a Blob, forwards progress, and cleans up", async () => {
    const blob = new Blob(["aac"]);
    const cleanup = vi.fn().mockResolvedValue(undefined);
    let emit: ((d: { stage: string; progress: number }) => void) | undefined;
    mockCore({
      platform: "ios",
      available: true,
      plugin: {
        addListener: vi.fn().mockImplementation((_: string, cb: typeof emit) => {
          emit = cb;
          return Promise.resolve({ remove: vi.fn() });
        }),
        pickAndExtract: vi.fn().mockImplementation(() => {
          emit?.({ stage: "extracting", progress: 40 });
          return Promise.resolve({ path: "/tmp/lesson-x.m4a", size: 3 });
        }),
        cleanup,
      },
    });
    const fetchMock = vi.fn().mockResolvedValue({ blob: async () => blob });
    vi.stubGlobal("fetch", fetchMock);

    const seen: Array<{ stage: string; progress: number }> = [];
    const { pickVideoAudio } = await import("./videoImport.ts");
    const out = await pickVideoAudio((p) => seen.push(p));

    expect(out).toBe(blob);
    expect(seen).toEqual([{ stage: "extracting", progress: 40 }]);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/tmp/lesson-x.m4a");
    expect(cleanup).toHaveBeenCalledWith({ path: "/tmp/lesson-x.m4a" });
  });

  it("propagates a native failure (no audio track) after removing the listener", async () => {
    const remove = vi.fn();
    mockCore({
      platform: "ios",
      available: true,
      plugin: {
        addListener: vi.fn().mockResolvedValue({ remove }),
        pickAndExtract: vi.fn().mockRejectedValue(new Error("that video has no audio track")),
      },
    });
    const { pickVideoAudio } = await import("./videoImport.ts");
    await expect(pickVideoAudio(() => {})).rejects.toThrow("no audio track");
    expect(remove).toHaveBeenCalled();
  });

  it("returns null off iOS so the caller falls back to the file input", async () => {
    mockCore({ platform: "web" });
    const { pickVideoAudio } = await import("./videoImport.ts");
    expect(await pickVideoAudio(() => {})).toBeNull();
  });
});

describe("extractSharedVideo", () => {
  it("extracts from a shared file path and returns the audio blob", async () => {
    const blob = new Blob(["aac"]);
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const extract = vi.fn().mockResolvedValue({ path: "/tmp/out.m4a" });
    mockCore({
      platform: "ios",
      available: true,
      plugin: {
        addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
        extract,
        cleanup,
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ blob: async () => blob }));
    const { extractSharedVideo } = await import("./videoImport.ts");
    const out = await extractSharedVideo("file:///Inbox/lesson.mov", () => {});
    expect(out).toBe(blob);
    expect(extract).toHaveBeenCalledWith({ path: "file:///Inbox/lesson.mov" });
    expect(cleanup).toHaveBeenCalledWith({ path: "/tmp/out.m4a" });
  });

  it("returns null off iOS so the caller can fall back to the raw read", async () => {
    mockCore({ platform: "web" });
    const { extractSharedVideo } = await import("./videoImport.ts");
    expect(await extractSharedVideo("file:///x.mov", () => {})).toBeNull();
  });
});
