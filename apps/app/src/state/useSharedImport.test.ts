import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The share router's job is the FORK: a shared PDF must reach the Library (and never the
 * lesson path), media must still reach a lesson, and anything else must be left alone.
 * Each case mocks the Capacitor + capture modules then imports fresh, matching videoImport.
 */
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

const PDF_B64 = btoa("%PDF-1.4 fake");

/** Mock every module the router reaches, returning the spies a case wants to assert on. */
function mockAll(
  opts: { captureResult?: Record<string, unknown>; consumeFiles?: string[] } = {},
) {
  const setPending = vi.fn();
  const openReader = vi.fn();
  const captureBytes = vi
    .fn()
    .mockResolvedValue(opts.captureResult ?? { format: "pdf", savedImport: { id: "abc" } });
  const consume = vi.fn().mockResolvedValue({ files: opts.consumeFiles ?? [] });

  vi.doMock("@capacitor/core", () => ({
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
    registerPlugin: () => ({ consume }),
  }));
  vi.doMock("@capacitor/app", () => ({ App: { getLaunchUrl: vi.fn(), addListener: vi.fn() } }));
  vi.doMock("@capacitor/filesystem", () => ({
    Filesystem: {
      readFile: vi.fn().mockResolvedValue({ data: PDF_B64 }),
      stat: vi.fn().mockResolvedValue({ size: 1 }),
    },
  }));
  vi.doMock("./usePendingShare.ts", () => ({
    usePendingShare: { getState: () => ({ set: setPending }) },
  }));
  vi.doMock("./useReaderSession.ts", () => ({
    useReaderSession: { getState: () => ({ openReader }) },
  }));
  vi.doMock("../library/importCapture.ts", () => ({ captureBytes }));
  vi.doMock("../library/pdfjs.ts", () => ({ pdfMeta: vi.fn() }));
  vi.doMock("../lessons/videoImport.ts", () => ({ extractSharedVideo: vi.fn() }));
  vi.doMock("../api/lessons.ts", () => ({ MAX_UPLOAD_MB: 100 }));

  return { setPending, openReader, captureBytes, consume };
}

describe("handleSharedUrl — a shared PDF", () => {
  it("captures it into the Library, opens the reader, and surfaces the Library", async () => {
    const { captureBytes, openReader, setPending } = mockAll();
    const onScore = vi.fn();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/Bach%20Partita.pdf", onScore);

    // Titled from the filename, with the extension dropped and the escape decoded. The
    // shared file's own path goes along too, so the capture can pin it by copying the file
    // instead of pushing the whole thing back over the bridge as base64.
    expect(captureBytes).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "Bach Partita.pdf",
      expect.objectContaining({ title: "Bach Partita", source: "file" }),
      expect.anything(),
      "file:///Inbox/Bach%20Partita.pdf",
    );
    expect(openReader).toHaveBeenCalledWith({ id: "abc" });
    expect(onScore).toHaveBeenCalled();
    expect(setPending).not.toHaveBeenCalled(); // must NOT be treated as a lesson
  });

  it("does not surface the Library when the capture failed", async () => {
    const { openReader } = mockAll({ captureResult: { format: "pdf", error: "bad pdf" } });
    const onScore = vi.fn();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/broken.pdf", onScore);

    expect(onScore).not.toHaveBeenCalled();
    expect(openReader).not.toHaveBeenCalled();
  });

  it("surfaces the Library for a MusicXML score, which has no reader to open", async () => {
    const { openReader } = mockAll({ captureResult: { format: "mxl", score: { id: 7 } } });
    const onScore = vi.fn();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/violin.mxl", onScore);

    expect(onScore).toHaveBeenCalled();
    expect(openReader).not.toHaveBeenCalled();
  });
});

describe("handleSharedUrl — everything else", () => {
  it("still routes shared audio to a lesson, untouched by the score fork", async () => {
    const { setPending, captureBytes } = mockAll();
    const onScore = vi.fn();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/lesson.m4a", onScore);

    expect(setPending).toHaveBeenCalled();
    expect(captureBytes).not.toHaveBeenCalled();
    expect(onScore).not.toHaveBeenCalled();
  });

  it("ignores a file that is neither media nor a score", async () => {
    const { setPending, captureBytes } = mockAll();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/notes.txt");

    expect(setPending).not.toHaveBeenCalled();
    expect(captureBytes).not.toHaveBeenCalled();
  });

  it("ignores an empty/absent launch URL (the ordinary cold start)", async () => {
    const { setPending, captureBytes } = mockAll();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl(undefined);

    expect(setPending).not.toHaveBeenCalled();
    expect(captureBytes).not.toHaveBeenCalled();
  });

  it("matches on the path, not a query string a sender appended", async () => {
    const { captureBytes } = mockAll();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/score.pdf?token=1", vi.fn());

    expect(captureBytes).toHaveBeenCalled();
  });
});

describe("drainSharedImports — the top-row Share Extension path", () => {
  it("imports every PDF the plugin hands back, and surfaces the Library", async () => {
    const { consume, captureBytes, openReader } = mockAll({
      consumeFiles: ["file:///Inbox/a.pdf", "file:///Inbox/b.pdf"],
    });
    const onScore = vi.fn();
    const { drainSharedImports } = await import("./useSharedImport.ts");

    await drainSharedImports(onScore);

    expect(consume).toHaveBeenCalledTimes(1);
    expect(captureBytes).toHaveBeenCalledTimes(2); // both drained files imported
    expect(openReader).toHaveBeenCalledTimes(2);
    expect(onScore).toHaveBeenCalled();
  });

  it("is a no-op when the drop-box is empty", async () => {
    const { consume, captureBytes } = mockAll({ consumeFiles: [] });
    const { drainSharedImports } = await import("./useSharedImport.ts");

    await drainSharedImports(vi.fn());

    expect(consume).toHaveBeenCalledTimes(1);
    expect(captureBytes).not.toHaveBeenCalled();
  });
});
