import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * How a captured PDF gets pinned. The fork matters more than it looks: a scan that is still
 * a file on the device must be pinned by COPYING that file, because the alternative —
 * `base64FromBytes` of the whole thing, handed back across the bridge to be decoded and
 * written again — is what hung the app on a real IMSLP download. Bytes that only ever
 * existed in JS (a page edit) have no file to copy and must still take the base64 route.
 */
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]); // %PDF-1.7

function mockStore() {
  const add = vi.fn().mockResolvedValue({ id: "hash", title: "Sonata" });
  const addFile = vi.fn().mockResolvedValue({ id: "hash", title: "Sonata" });
  vi.doMock("../state/useImports.ts", () => ({
    useImports: { getState: () => ({ add, addFile }) },
    hashBytes: vi.fn().mockResolvedValue("hash"),
    base64FromBytes: vi.fn().mockReturnValue("BASE64"),
  }));
  vi.doMock("../api/imports.ts", () => ({ importScore: vi.fn() }));
  return { add, addFile };
}

const pdfMeta = vi.fn().mockResolvedValue({ pageCount: 65, intrinsicW: 612, intrinsicH: 792 });

describe("captureBytes — pinning a PDF", () => {
  it("copies the file when one is given, instead of re-encoding it", async () => {
    const { add, addFile } = mockStore();
    const { captureBytes } = await import("./importCapture.ts");

    const res = await captureBytes(
      PDF,
      "Sonata.pdf",
      { title: "Sonata", source: "imslp" },
      pdfMeta,
      "file:///tmp/imslp-abc.pdf",
    );

    expect(addFile).toHaveBeenCalledWith(
      expect.objectContaining({ id: "hash", kind: "pdf", pageCount: 65 }),
      "file:///tmp/imslp-abc.pdf",
    );
    expect(add).not.toHaveBeenCalled(); // no base64 of a 65-page scan
    expect(res.savedImport).toEqual({ id: "hash", title: "Sonata" });
  });

  it("still takes the base64 route for bytes with no file behind them", async () => {
    const { add, addFile } = mockStore();
    const { captureBytes } = await import("./importCapture.ts");

    await captureBytes(PDF, "Sonata.pdf", { title: "Sonata", source: "file" }, pdfMeta);

    expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: "hash" }), "BASE64");
    expect(addFile).not.toHaveBeenCalled();
  });

  it("reports a real failure when the pin doesn't stick", async () => {
    const { addFile } = mockStore();
    addFile.mockResolvedValue(null);
    const { captureBytes } = await import("./importCapture.ts");

    const res = await captureBytes(
      PDF,
      "Sonata.pdf",
      { title: "Sonata", source: "imslp" },
      pdfMeta,
      "file:///tmp/imslp-abc.pdf",
    );

    expect(res.savedImport).toBeUndefined();
    expect(res.error).toBe("Couldn't save the file on this device.");
  });
});
