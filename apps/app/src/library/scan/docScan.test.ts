/**
 * What the bridge to Apple's document camera must NOT do quietly.
 *
 * The pages cross as tmp files and are read back over the asset scheme; a read that fails
 * (both `readFileBytes` tiers refusing) drops that page. Nothing is persisted until Save, so a
 * dropped page is a page the user has to scan again — and they only can if they are told
 * BEFORE they put the book away, and if the tmp file was not already deleted underneath them.
 */
import { describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  isAvailable: vi.fn(async () => ({ available: true })),
  scan: vi.fn(),
}));
const fs = vi.hoisted(() => ({ deleteFile: vi.fn(async (_opts: { path: string }) => {}) }));
const files = vi.hoisted(() => ({ readFileBytes: vi.fn() }));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => native,
}));
vi.mock("@capacitor/filesystem", () => ({ Filesystem: fs }));
vi.mock("../../state/fileBytes.ts", () => ({ readFileBytes: files.readFileBytes }));

import { presentDocScan } from "./docScan.ts";

const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, n]);

describe("a page whose bytes cannot be read back", () => {
  it("reports how many were captured, so the caller can say some are missing", async () => {
    native.scan.mockResolvedValue({ status: "done", pages: ["/tmp/1", "/tmp/2", "/tmp/3"] });
    files.readFileBytes.mockImplementation(async (path: string) =>
      path === "/tmp/2" ? null : jpeg(1),
    );

    const res = await presentDocScan();

    expect(res.status).toBe("done");
    if (res.status !== "done") return;
    expect(res.pages).toHaveLength(2);
    // Without this the caller shows "2 pages captured" for a three-page scan and no error:
    // the missing page is discovered later, on a stand, with no way back to it.
    expect(res.captured).toBe(3);
  });

  it("keeps the tmp file of the page it could not read", async () => {
    fs.deleteFile.mockClear();
    native.scan.mockResolvedValue({ status: "done", pages: ["/tmp/1", "/tmp/2"] });
    files.readFileBytes.mockImplementation(async (path: string) =>
      path === "/tmp/2" ? null : jpeg(1),
    );

    await presentDocScan();

    // The tmp copy is the only copy there is; deleting it after a failed read is what makes
    // the loss unrecoverable.
    expect(fs.deleteFile.mock.calls.map(([opts]) => opts.path)).toEqual(["/tmp/1"]);
  });

  it("counts a page the native side lost before it could be written", async () => {
    // VisionKit shot three pages; one never reached the tmp dir (a JPEG that would not
    // encode, or a full disk mid-scan). The two that did read back fine — so the path count
    // alone would say "2 of 2" and the gap would surface later, on the stand.
    native.scan.mockResolvedValue({ status: "done", pages: ["/tmp/1", "/tmp/2"], captured: 3 });
    files.readFileBytes.mockImplementation(async () => jpeg(1));

    const res = await presentDocScan();

    expect(res.status).toBe("done");
    if (res.status !== "done") return;
    expect(res.pages).toHaveLength(2);
    expect(res.captured).toBe(3);
  });

  it("still reports every page of a scan that read back cleanly", async () => {
    native.scan.mockResolvedValue({ status: "done", pages: ["/tmp/1", "/tmp/2"] });
    files.readFileBytes.mockImplementation(async () => jpeg(1));

    const res = await presentDocScan();

    expect(res.status).toBe("done");
    if (res.status !== "done") return;
    expect(res.pages).toHaveLength(2);
    expect(res.captured).toBe(2);
  });

  it("is an error when nothing at all could be read", async () => {
    native.scan.mockResolvedValue({ status: "done", pages: ["/tmp/1"] });
    files.readFileBytes.mockImplementation(async () => null);

    expect((await presentDocScan()).status).toBe("error");
  });
});
