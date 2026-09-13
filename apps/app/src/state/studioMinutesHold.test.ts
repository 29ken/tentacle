/**
 * Studio minutes at sign-out: the flush, and what the practice hold keeps.
 *
 * The Studio's day buckets reach the account only through useStudioStatsSync's
 * minute-tick PUT, which swallows failure and waits for the next tick — so a
 * Studio-only session practised offline left nothing for the practice snapshot's
 * own sign-out flush to notice: it answered "nothing", no hold was set, and the
 * purge took the buckets and their durable copy while the server kept only its
 * last successful total. Two things pinned here: the sign-out has a flush of its
 * own for the minutes, and a hold keeps the durable mirror as well as the
 * localStorage buckets, because the mirror exists to outlive exactly the storage
 * those buckets live in.
 *
 * Both tiers are faked — localStorage (hoisted, because the scope manager captures
 * it at module load) and the native filesystem — so the hold and the mirror are
 * exercised for real, on the real scope manager.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { files, storage } = vi.hoisted(() => {
  const m = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return { files: new Map<string, string>(), storage };
});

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
    rename: () => Promise.resolve(),
  },
}));
vi.mock("./secureToken.ts", () => ({
  getToken: () => Promise.resolve(null),
  getTokenSync: () => null,
  setToken: vi.fn(),
  clearToken: vi.fn(),
  migrateLegacyToken: () => Promise.resolve(),
  getUserBlob: () => Promise.resolve(null),
  setUserBlob: vi.fn(),
  clearUserBlob: vi.fn(),
}));
vi.mock("./resourceCache.ts", () => ({ clearCache: vi.fn() }));
vi.mock("../api/student.ts", () => ({ recordStudioSession: vi.fn().mockResolvedValue(true) }));
const api = vi.hoisted(() => ({
  community: {
    syncPracticeMinutes: vi.fn<(t: string, m: Record<string, number>) => Promise<{ total_minutes: number }>>(),
    practiceMinutes: vi.fn(),
  },
}));
vi.mock("../api/community.ts", () => api);

import { accountScope } from "./accountScope.ts";
import { todayMs } from "./studioTime.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useStudioSession } from "./useStudioSession.ts";
import { _setSyncedForTests, flushStudioMinutes } from "./useStudioStatsSync.ts";

/** Let the fire-and-forget mirror write land. */
const settle = () => new Promise((r) => setTimeout(r, 0));

function practise(minutes: number): void {
  useStudioSession.getState().enter();
  useStudioSession.getState().accrue(minutes * 60_000);
  useStudioSession.getState().flush();
}

beforeEach(() => {
  storage.clear();
  files.clear();
  vi.clearAllMocks();
  _setSyncedForTests(null);
  accountScope.switchTo(null);
  accountScope.releasePractice("ken");
  useStudioSession.setState({ totals: { daily: {}, lifetimeMs: 0 }, breakTotals: { daily: {}, lifetimeMs: 0 } });
  useCommunityAuth.setState({ token: "t", user: { id: 1, username: "ken" } as never });
});

afterEach(() => {
  useCommunityAuth.setState({ token: null, user: null });
});

describe("flushStudioMinutes", () => {
  it("answers nothing when signed out, or when the server already has the minutes", async () => {
    useCommunityAuth.setState({ token: null });
    expect(await flushStudioMinutes()).toBe("nothing");
    expect(api.community.syncPracticeMinutes).not.toHaveBeenCalled();

    useCommunityAuth.setState({ token: "t" });
    accountScope.switchTo("ken");
    expect(await flushStudioMinutes()).toBe("nothing"); // nothing practised yet
    expect(api.community.syncPracticeMinutes).not.toHaveBeenCalled();
  });

  it("pushes the minutes the tick never managed to, and remembers that it did", async () => {
    accountScope.switchTo("ken");
    practise(25);
    api.community.syncPracticeMinutes.mockResolvedValue({ total_minutes: 25 });
    expect(await flushStudioMinutes()).toBe("synced");
    expect(api.community.syncPracticeMinutes).toHaveBeenCalledTimes(1);
    const [, minutes] = api.community.syncPracticeMinutes.mock.calls[0]!;
    expect(Object.values(minutes)).toEqual([25]);
    // Same minutes, second ask: the server has them.
    expect(await flushStudioMinutes()).toBe("nothing");
    expect(api.community.syncPracticeMinutes).toHaveBeenCalledTimes(1);
  });

  it("reports failure when offline, and when the request never answers", async () => {
    accountScope.switchTo("ken");
    practise(25);
    api.community.syncPracticeMinutes.mockRejectedValue(new Error("offline"));
    expect(await flushStudioMinutes()).toBe("failed");
    api.community.syncPracticeMinutes.mockReturnValue(new Promise(() => {}));
    expect(await flushStudioMinutes(20)).toBe("failed");
  });
});

describe("the practice hold and the studio mirror", () => {
  it("keeps the durable copy under the account's own scope while the hold is set", async () => {
    accountScope.switchTo("ken");
    practise(25);
    await settle();
    expect(files.size).toBe(1);

    // The sign-out could not upload: hold, then leave the scope (what signOut does).
    accountScope.holdPractice("ken");
    accountScope.switchTo(null);
    await settle();
    expect(files.size).toBe(1);
    // The next person on the device sees none of it…
    expect(todayMs(useStudioSession.getState().totals)).toBe(0);

    // …and the account, back, finds its minutes even with the WebView storage gone.
    storage.clear();
    accountScope.switchTo("ken");
    await settle();
    expect(todayMs(useStudioSession.getState().totals)).toBe(25 * 60_000);
  });

  it("still drops the durable copy on an ordinary sign-out", async () => {
    accountScope.switchTo("ken");
    practise(25);
    await settle();
    expect(files.size).toBe(1);

    accountScope.switchTo(null);
    await settle();
    expect(files.size).toBe(0);
  });
});
