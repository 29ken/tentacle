import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The mirror only does anything on a device, so the whole file is exercised
 * against a fake native filesystem — without it every assertion here would pass
 * vacuously against the documented web no-op.
 */
const { files } = vi.hoisted(() => ({ files: new Map<string, string>() }));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    readFile: ({ path }: { path: string }) =>
      files.has(path) ? Promise.resolve({ data: files.get(path) }) : Promise.reject(new Error("ENOENT")),
    writeFile: ({ path, data }: { path: string; data: string }) => {
      files.set(path, data);
      return Promise.resolve();
    },
    deleteFile: ({ path }: { path: string }) => {
      files.delete(path);
      return Promise.resolve();
    },
  },
}));

import { accountScope } from "./accountScope.ts";
import { clearStudioMirror, readStudioMirror, writeStudioMirror } from "./studioMirror.ts";
import { emptyTotals } from "./studioTime.ts";

/** Let the fire-and-forget write land. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const DAY = "2026-08-17";
const fifteen = { daily: { [DAY]: 15 * 60_000 }, lifetimeMs: 90 * 60_000 };

beforeEach(() => {
  files.clear();
  accountScope.switchTo(null);
});

describe("studioMirror", () => {
  it("round-trips the day buckets it was handed", async () => {
    writeStudioMirror({ totals: fifteen, breakTotals: emptyTotals() });
    await settle();
    expect(await readStudioMirror()).toEqual({ totals: fifteen, breakTotals: emptyTotals() });
  });

  it("reads nothing when nothing was ever written", async () => {
    expect(await readStudioMirror()).toBeNull();
  });

  it("keeps each account's copy to itself", async () => {
    accountScope.switchTo("ken");
    writeStudioMirror({ totals: fifteen, breakTotals: emptyTotals() });
    await settle();
    // The next person on this device must not inherit that practice time.
    accountScope.switchTo(null);
    accountScope.switchTo("sam");
    expect(await readStudioMirror()).toBeNull();
    accountScope.switchTo(null);
    accountScope.switchTo("ken");
    expect((await readStudioMirror())?.totals.daily[DAY]).toBe(15 * 60_000);
  });

  it("treats a truncated file as nothing to restore, not as zero", async () => {
    writeStudioMirror({ totals: fifteen, breakTotals: emptyTotals() });
    await settle();
    for (const path of files.keys()) files.set(path, '{"totals":{"daily":');
    expect(await readStudioMirror()).toBeNull();
  });

  it("drops the day entries it can't trust rather than the whole file", async () => {
    writeStudioMirror({
      totals: { daily: { [DAY]: 15 * 60_000, bogus: NaN }, lifetimeMs: 90 * 60_000 },
      breakTotals: emptyTotals(),
    });
    await settle();
    const back = await readStudioMirror();
    expect(back?.totals.daily).toEqual({ [DAY]: 15 * 60_000 });
  });

  it("clears an account's copy on the way out", async () => {
    accountScope.switchTo("ken");
    writeStudioMirror({ totals: fifteen, breakTotals: emptyTotals() });
    await settle();
    clearStudioMirror("ken");
    await settle();
    expect(await readStudioMirror()).toBeNull();
  });
});
