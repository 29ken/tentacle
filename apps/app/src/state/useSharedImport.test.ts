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
  opts: {
    captureResult?: Record<string, unknown>;
    consumeFiles?: string[];
    inboxFiles?: { name: string; type?: string; mtime?: number }[];
  } = {},
) {
  const setPending = vi.fn();
  const openReader = vi.fn();
  const captureBytes = vi
    .fn()
    .mockResolvedValue(opts.captureResult ?? { format: "pdf", savedImport: { id: "abc" } });
  const consume = vi.fn().mockResolvedValue({ files: opts.consumeFiles ?? [] });
  const deleteFile = vi.fn().mockResolvedValue(undefined);
  const readdir = vi
    .fn()
    .mockResolvedValue({ files: (opts.inboxFiles ?? []).map((f) => ({ type: "file", ...f })) });

  vi.doMock("@capacitor/core", () => ({
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
    registerPlugin: () => ({ consume }),
  }));
  vi.doMock("@capacitor/app", () => ({ App: { getLaunchUrl: vi.fn(), addListener: vi.fn() } }));
  vi.doMock("@capacitor/filesystem", () => ({
    Directory: { Data: "DATA" },
    Filesystem: {
      readFile: vi.fn().mockResolvedValue({ data: PDF_B64 }),
      stat: vi.fn().mockResolvedValue({ size: 1 }),
      deleteFile,
      readdir,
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
  const notify = vi.fn();
  vi.doMock("../ui/notices.ts", () => ({ notify }));

  return { setPending, openReader, captureBytes, consume, deleteFile, readdir, notify };
}

describe("purgeSharedInbox — sign-out", () => {
  it("empties the share drop-box and every Inbox file without importing anything", async () => {
    const { consume, deleteFile, captureBytes, setPending } = mockAll({
      consumeFiles: ["file:///Inbox/Etude.pdf"],
      // One stray and one fresh: the hour-old rule the launch sweep uses does not apply here.
      inboxFiles: [{ name: "old.pdf", mtime: 1 }, { name: "fresh.m4a", mtime: Date.now() }],
    });
    const { purgeSharedInbox } = await import("./useSharedImport.ts");

    await purgeSharedInbox();

    expect(consume).toHaveBeenCalledTimes(1); // the App Group box is emptied through the plugin
    expect(captureBytes).not.toHaveBeenCalled(); // …and nothing in it reaches the Library
    expect(setPending).not.toHaveBeenCalled(); // …or a lesson
    expect(deleteFile).toHaveBeenCalledTimes(3); // the consumed PDF + both Inbox files
  });

  it("is a no-op off-device", async () => {
    const { consume, deleteFile } = mockAll({ consumeFiles: ["file:///Inbox/Etude.pdf"] });
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { isNativePlatform: () => false, isPluginAvailable: () => false },
      registerPlugin: () => ({ consume }),
    }));
    const { purgeSharedInbox } = await import("./useSharedImport.ts");
    await purgeSharedInbox();
    expect(consume).not.toHaveBeenCalled();
    expect(deleteFile).not.toHaveBeenCalled();
  });
});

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

  it("keeps the Inbox copy when the import fails, says so, and the Retry runs it again", async () => {
    // The only copy used to be deleted in a finally while nothing was shown — the share
    // simply appeared to have done nothing (audit b3#54). Ken: keep it, tell them, offer
    // a way on.
    const { deleteFile, notify, captureBytes } = mockAll({ captureResult: { format: "pdf", error: "bad pdf" } });
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/broken.pdf");

    expect(deleteFile).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    const n = notify.mock.calls[0][0];
    expect(n.text).toBe("Couldn't import broken.pdf.");
    expect(n.action?.label).toBe("Retry");

    // The file is still there, so Retry can succeed where the first try did not.
    captureBytes.mockResolvedValueOnce({ format: "pdf", savedImport: { id: "abc" } });
    n.action.run();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(deleteFile).toHaveBeenCalledTimes(1); // spent now
  });

  it("deletes the Inbox copy only once the import has actually succeeded", async () => {
    const { deleteFile, notify } = mockAll();
    const { handleSharedUrl } = await import("./useSharedImport.ts");
    await handleSharedUrl("file:///Inbox/Bach%20Partita.pdf");
    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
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

describe("Inbox cleanup — a share must not leave a permanent copy behind", () => {
  it("deletes the Inbox file once a shared PDF has been imported", async () => {
    const { deleteFile } = mockAll();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/Bach%20Partita.pdf", vi.fn());

    expect(deleteFile).toHaveBeenCalledWith({ path: "file:///Inbox/Bach%20Partita.pdf" });
  });

  it("keeps the Inbox file when the capture failed — the Retry notice needs it", async () => {
    // This used to assert the opposite ("nothing ever retries it"). Something does now:
    // the notice's Retry, and the hour-old sweep still bounds what nobody retries.
    const { deleteFile, notify } = mockAll({ captureResult: { format: "pdf", error: "bad pdf" } });
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/broken.pdf", vi.fn());

    expect(deleteFile).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("deletes the Inbox copy of shared audio once it became an in-memory File", async () => {
    const { deleteFile, setPending } = mockAll();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///Inbox/lesson.m4a");

    expect(setPending).toHaveBeenCalled();
    expect(deleteFile).toHaveBeenCalledWith({ path: "file:///Inbox/lesson.m4a" });
  });

  it("never deletes a handled file that is not in the Inbox — those are not ours", async () => {
    const { deleteFile, captureBytes } = mockAll();
    const { handleSharedUrl } = await import("./useSharedImport.ts");

    await handleSharedUrl("file:///private/downloads/score.pdf", vi.fn());

    expect(captureBytes).toHaveBeenCalled();
    expect(deleteFile).not.toHaveBeenCalled();
  });
});

describe("sweepInbox — strays of past sessions", () => {
  const HOUR = 60 * 60 * 1000;

  it("deletes files old enough that no live handler can still want them, keeping fresh ones", async () => {
    const { deleteFile } = mockAll({
      inboxFiles: [
        { name: "old-share.pdf", mtime: 0 },
        { name: "just-arrived.pdf", mtime: 10 * HOUR - 1000 },
      ],
    });
    const { sweepInbox } = await import("./useSharedImport.ts");

    await sweepInbox(10 * HOUR);

    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith({ path: "Inbox/old-share.pdf", directory: "DATA" });
  });

  it("leaves directories alone", async () => {
    const { deleteFile } = mockAll({
      inboxFiles: [{ name: "nested", type: "directory", mtime: 0 }],
    });
    const { sweepInbox } = await import("./useSharedImport.ts");

    await sweepInbox(10 * HOUR);

    expect(deleteFile).not.toHaveBeenCalled();
  });

  it("survives an Inbox that does not exist yet", async () => {
    const { deleteFile, readdir } = mockAll();
    readdir.mockRejectedValue(new Error("no Inbox"));
    const { sweepInbox } = await import("./useSharedImport.ts");

    await expect(sweepInbox()).resolves.toBeUndefined();
    expect(deleteFile).not.toHaveBeenCalled();
  });
});
