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
  bootSignedIn: () => false,
  clearSignedInMarker: vi.fn(),
  setSignedInMarker: vi.fn(),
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
import { dayKey, todayMs } from "./studioTime.ts";
import { useSyncStatus } from "./syncStatus.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { STUDIO_MINUTES_CHANNEL, useStudioSession } from "./useStudioSession.ts";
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
  // The account's pull has landed for this token — the state a sign-out normally
  // finds; the tests that need it pending say so themselves.
  useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, "t");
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

  it("holds rather than pushes while the account's pull is still in flight", async () => {
    // Before the pull the buckets may carry absorbed anonymous minutes the mirror
    // has not been folded under; pushed now, the server would keep them as the
    // day's whole and the restore would count them twice.
    useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, null);
    accountScope.switchTo("ken");
    practise(25);
    expect(await flushStudioMinutes()).toBe("failed");
    expect(api.community.syncPracticeMinutes).not.toHaveBeenCalled();
  });

  it("has nothing to hold when nothing was practised, even before the pull", async () => {
    // A sign-in on dead Wi-Fi never gets its pull. Signing out again with no
    // minutes on the device must not set a hold with nothing under it — the
    // player would be told their practice had not uploaded when there was none.
    useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, null);
    accountScope.switchTo("ken");
    expect(await flushStudioMinutes()).toBe("nothing");
    expect(api.community.syncPracticeMinutes).not.toHaveBeenCalled();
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
    accountScope.holdPractice("ken", "2026-01-01T00:00:00Z");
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

describe("anonymous minutes absorbed before the account's pull lands", () => {
  const today = dayKey();
  /** Twenty minutes practised signed out on this device, waiting under the bare key. */
  function anonymousPile(): void {
    storage.setItem(
      "tentacle.studio.v1",
      JSON.stringify({ totals: { daily: { [today]: 20 * 60_000 }, lifetimeMs: 20 * 60_000 } }),
    );
  }

  it("survive a restore that already had the day from another device", () => {
    // Home phone: 30 minutes today, on the server. School iPad, signed out: 20
    // minutes, then sign in and "Keep". The tap lands before the GET returns.
    useCommunityAuth.setState({ token: null });
    useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, null);
    anonymousPile();
    accountScope.switchTo("ken"); // real practice in the pile → the claim question
    accountScope.resolveClaim(true); // "Keep"
    useCommunityAuth.setState({ token: "t" });
    expect(todayMs(useStudioSession.getState().totals)).toBe(20 * 60_000);

    // …and now the mirror arrives. A max on the day used to keep 30 and drop the 20.
    useStudioSession.getState().restoreFromAccount({ [today]: 30 }, 3000);
    useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, "t");
    expect(todayMs(useStudioSession.getState().totals)).toBe(50 * 60_000);
    expect(useStudioSession.getState().totals.lifetimeMs).toBe(3020 * 60_000);

    // Owed once: a second pull (a fresh token) must not add the pile again.
    useStudioSession.getState().restoreFromAccount({ [today]: 50 }, 3020);
    expect(todayMs(useStudioSession.getState().totals)).toBe(50 * 60_000);
  });

  it("are simply summed when the pull had already landed", () => {
    // The GET came back before the tap: the buckets are restored, the sum is right.
    useCommunityAuth.setState({ token: null });
    useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, null);
    anonymousPile();
    accountScope.switchTo("ken");
    useCommunityAuth.setState({ token: "t" });
    useStudioSession.getState().restoreFromAccount({ [today]: 30 }, 3000);
    useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, "t");
    accountScope.resolveClaim(true);
    expect(todayMs(useStudioSession.getState().totals)).toBe(50 * 60_000);
  });

  it("are not owed to the next account after a sign-out", () => {
    useCommunityAuth.setState({ token: null });
    useSyncStatus.getState().markRestored(STUDIO_MINUTES_CHANNEL, null);
    anonymousPile();
    accountScope.switchTo("ken");
    accountScope.resolveClaim(true);
    accountScope.switchTo(null); // signed out before the pull ever landed
    accountScope.switchTo("sam");
    useCommunityAuth.setState({ token: "t2" });
    useStudioSession.getState().restoreFromAccount({ [today]: 30 }, 30);
    expect(todayMs(useStudioSession.getState().totals)).toBe(30 * 60_000);
  });
});
