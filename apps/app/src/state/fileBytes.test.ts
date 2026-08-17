import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The point of `readFileBytes` is what it does NOT do: a file on the device must reach JS as
 * bytes without being turned into a base64 string first. That round-trip is what froze the
 * app on a real IMSLP scan, so the tests below assert the fast path is actually taken — and
 * that the slow one is still there when the fast one is unavailable, because an import must
 * not fail just because a shell can't serve the file scheme.
 */
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-

function mockCapacitor(opts: { native?: boolean; convertFileSrc?: boolean } = {}) {
  const readFile = vi.fn().mockResolvedValue({ data: btoa("%PDF-") });
  const getUri = vi.fn().mockResolvedValue({ uri: "file:///data/tentacle-imports/abc" });
  const deleteFile = vi.fn().mockResolvedValue(undefined);
  vi.doMock("@capacitor/core", () => ({
    Capacitor: {
      isNativePlatform: () => opts.native ?? true,
      ...(opts.convertFileSrc === false
        ? {}
        : { convertFileSrc: (p: string) => `capacitor://localhost/_capacitor_file_${p}` }),
    },
  }));
  vi.doMock("@capacitor/filesystem", () => ({
    Directory: { Data: "DATA" },
    Filesystem: { readFile, getUri, deleteFile },
  }));
  return { readFile, getUri, deleteFile };
}

describe("readFileBytes", () => {
  it("reads through the file scheme, never as base64", async () => {
    const { readFile } = mockCapacitor();
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, arrayBuffer: async () => BYTES.buffer.slice(0) });
    vi.stubGlobal("fetch", fetchMock);

    const { readFileBytes } = await import("./fileBytes.ts");
    const out = await readFileBytes("file:///tmp/imslp-1.pdf");

    expect(fetchMock).toHaveBeenCalledWith(
      "capacitor://localhost/_capacitor_file_file:///tmp/imslp-1.pdf",
    );
    expect(out).toEqual(BYTES);
    expect(readFile).not.toHaveBeenCalled(); // the whole point — no base64 round-trip
  });

  it("resolves a Capacitor Directory to a real path first", async () => {
    const { getUri } = mockCapacitor();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => BYTES.buffer.slice(0) }),
    );

    const { readFileBytes } = await import("./fileBytes.ts");
    const { Directory } = await import("@capacitor/filesystem");
    await readFileBytes("tentacle-imports/abc", Directory.Data);

    expect(getUri).toHaveBeenCalledWith({ path: "tentacle-imports/abc", directory: "DATA" });
  });

  it("falls back to base64 when the file scheme can't serve it", async () => {
    const { readFile } = mockCapacitor();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no scheme handler")));

    const { readFileBytes } = await import("./fileBytes.ts");
    const out = await readFileBytes("file:///tmp/imslp-1.pdf");

    expect(readFile).toHaveBeenCalled();
    expect(out).toEqual(BYTES);
  });

  it("returns null rather than throwing when the file is simply gone", async () => {
    const { readFile } = mockCapacitor();
    readFile.mockRejectedValue(new Error("ENOENT"));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));

    const { readFileBytes } = await import("./fileBytes.ts");
    expect(await readFileBytes("file:///tmp/missing.pdf")).toBeNull();
  });

  it("skips the file scheme entirely off native", async () => {
    const { readFile } = mockCapacitor({ native: false });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { readFileBytes } = await import("./fileBytes.ts");
    await readFileBytes("some/path");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(readFile).toHaveBeenCalled();
  });
});

describe("deleteFileAt", () => {
  it("swallows a failed delete — cleanup must never fail an import", async () => {
    const { deleteFile } = mockCapacitor();
    deleteFile.mockRejectedValue(new Error("gone"));

    const { deleteFileAt } = await import("./fileBytes.ts");
    await expect(deleteFileAt("file:///tmp/x.pdf")).resolves.toBeUndefined();
    expect(deleteFile).toHaveBeenCalledWith({ path: "file:///tmp/x.pdf" });
  });
});
