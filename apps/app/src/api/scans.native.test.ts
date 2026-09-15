/**
 * The native scan download — the path a device actually takes — has no signal to abort,
 * so it is raced against the transfer ceiling. Without that, a download that stalled on
 * Android (whose WebView download does not bound itself) held the library's "fetching"
 * spinner for ever.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn(async () => "tok") }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
const downloadFile = vi.fn();
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: { downloadFile: (...a: unknown[]) => downloadFile(...a), getUri: vi.fn() },
}));

import { SCAN_TRANSFER_TIMEOUT_MS, fetchScan, withinTransferCeiling } from "./scans.ts";

describe("the native scan download", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    downloadFile.mockReset();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<never>(() => {})));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives up once the transfer ceiling has passed, without starting a second copy", async () => {
    downloadFile.mockImplementation(() => new Promise<never>(() => {}));
    const pull = fetchScan("abc");
    await vi.advanceTimersByTimeAsync(SCAN_TRANSFER_TIMEOUT_MS + 1);
    await expect(pull).resolves.toBeNull();
    expect(downloadFile).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("hands over the file when the download lands in time", async () => {
    downloadFile.mockImplementation(async () => ({ path: "file:///cache/abc.pdf" }));
    const pull = fetchScan("abc");
    await vi.advanceTimersByTimeAsync(10);
    await expect(pull).resolves.toEqual({ kind: "file", uri: "file:///cache/abc.pdf", path: "tentacle-scan-fetch/abc.pdf" });
  });

  it("clears its timer when the download wins the race", async () => {
    const won = withinTransferCeiling(Promise.resolve("bytes"));
    await expect(won).resolves.toBe("bytes");
    expect(vi.getTimerCount()).toBe(0);
  });
});
