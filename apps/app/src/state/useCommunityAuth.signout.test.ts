/**
 * Sign-out syncs first, and holds what it cannot upload (audit b3#48).
 *
 * The flush is usePracticeSync's; here it is stood in for through its test seam, so
 * the three outcomes can be forced. The scope manager underneath is the real one,
 * on an in-memory localStorage, so the purge and the hold are exercised for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The scope manager captures localStorage when its module loads, so the fake has to
// exist before any import below runs — hence hoisted.
const { keychain, storage } = vi.hoisted(() => {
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
    dump: () => Object.fromEntries(m),
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return { keychain: { token: null as string | null, blob: null as string | null }, storage };
});
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("./secureToken.ts", () => ({
  getToken: () => Promise.resolve(keychain.token),
  getTokenSync: () => null,
  setToken: vi.fn(),
  clearToken: vi.fn(),
  migrateLegacyToken: () => Promise.resolve(),
  getUserBlob: () => Promise.resolve(keychain.blob),
  setUserBlob: vi.fn(),
  clearUserBlob: vi.fn(),
}));
vi.mock("./resourceCache.ts", () => ({ clearCache: vi.fn() }));
vi.mock("./firebaseAuth.ts", () => ({ firebaseSignOut: vi.fn() }));
vi.mock("../library/purgeLibrary.ts", () => ({ purgeLocalLibrary: vi.fn() }));
const notices = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../ui/notices.ts", () => notices);

import { accountScope, scopeSuffix } from "./accountScope.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { _setFlusherForTests, flushPracticeSync } from "./usePracticeSync.ts";

const HISTORY = "tentacle.history.v1" + scopeSuffix("ken");

beforeEach(() => {
  storage.clear();
  vi.clearAllMocks();
  useCommunityAuth.setState({ token: "t", user: { id: 1, username: "ken" } as never });
  accountScope.switchTo("ken");
  storage.setItem(HISTORY, "[1]");
  accountScope.releasePractice("ken");
});

afterEach(() => {
  _setFlusherForTests(null);
});

describe("flushPracticeSync", () => {
  it("answers nothing with no hook mounted, and times out to failed", async () => {
    _setFlusherForTests(null);
    expect(await flushPracticeSync()).toBe("nothing");
    _setFlusherForTests(() => new Promise(() => {}));
    expect(await flushPracticeSync(20)).toBe("failed");
    _setFlusherForTests(async () => "synced");
    expect(await flushPracticeSync()).toBe("synced");
  });
});

describe("signOut", () => {
  it("purges as before when the upload lands", async () => {
    _setFlusherForTests(async () => "synced");
    await useCommunityAuth.getState().signOut();
    expect(accountScope.practiceHeld("ken")).toBe(false);
    expect(storage.dump()[HISTORY]).toBeUndefined();
    expect(notices.notify).not.toHaveBeenCalled();
  });

  it("holds the practice under the account's own scope when it cannot upload, and says so", async () => {
    _setFlusherForTests(async () => "failed");
    await useCommunityAuth.getState().signOut();
    expect(useCommunityAuth.getState().token).toBeNull();
    expect(accountScope.practiceHeld("ken")).toBe(true);
    expect(storage.dump()[HISTORY]).toBe("[1]"); // still there, under ::u:ken
    expect(notices.notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("hasn't uploaded yet"), key: "practice-held" }),
    );
    // The next person is anonymous and sees none of it: the active scope moved on.
    expect(storage.getItem("tentacle.history.v1")).toBeNull();
  });
});
