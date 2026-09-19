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
  bootSignedIn: () => false,
  clearSignedInMarker: vi.fn(),
  setSignedInMarker: vi.fn(),
  getUserBlob: () => Promise.resolve(keychain.blob),
  setUserBlob: vi.fn(),
  clearUserBlob: vi.fn(),
}));
vi.mock("./resourceCache.ts", () => ({ clearCache: vi.fn() }));
vi.mock("./firebaseAuth.ts", () => ({ firebaseSignOut: vi.fn() }));
vi.mock("../library/purgeLibrary.ts", () => ({ purgeLocalLibrary: vi.fn() }));
const notices = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../ui/notices.ts", () => notices);
// The shelf's flush is stood in for the same way the practice one is; the scans' parking
// is a spy, since what it moves lives in a store this test has no reason to load.
const shelf = vi.hoisted(() => ({
  flushShelfSync: vi.fn(async (): Promise<"synced" | "nothing" | "failed" | "blocked"> => "nothing"),
}));
vi.mock("../library/shelf/shelfSync.ts", () => shelf);
const scans = vi.hoisted(() => ({ parkUnsentScans: vi.fn((): boolean => false) }));
vi.mock("../library/shelf/scanSync.ts", () => scans);
// The Studio's own flush — stood in for the same way, so the sign-out's wiring of
// the two roads can be exercised without the studio store's module graph.
const studio = vi.hoisted(() => ({
  flushStudioMinutes: vi.fn(async (): Promise<"synced" | "nothing" | "failed" | "blocked"> => "nothing"),
}));
vi.mock("./useStudioStatsSync.ts", () => studio);

import { accountScope, scopeSuffix } from "./accountScope.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { _setFlusherForTests, flushPracticeSync } from "./usePracticeSync.ts";

const HISTORY = "tentacle.history.v1" + scopeSuffix("ken");
const FOLDERS = "tentacle.library.folders" + scopeSuffix("ken");
const STUDIO = "tentacle.studio.v1" + scopeSuffix("ken");

const KEN_PROFILE = { username: "ken", created_at: "2026-01-01T00:00:00Z", consent_status: "granted" as const };
const KEN = KEN_PROFILE as never;

beforeEach(() => {
  storage.clear();
  vi.clearAllMocks();
  useCommunityAuth.setState({ token: "t", user: KEN });
  accountScope.switchTo("ken");
  storage.setItem(HISTORY, "[1]");
  storage.setItem(FOLDERS, "[]");
  accountScope.releasePractice("ken");
  accountScope.releaseLibrary("ken");
  shelf.flushShelfSync.mockResolvedValue("nothing");
  scans.parkUnsentScans.mockReturnValue(false);
  storage.setItem(STUDIO, '{"totals":{"daily":{"2026-09-14":1500000},"lifetimeMs":1500000}}');
  studio.flushStudioMinutes.mockResolvedValue("nothing");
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
  it("holds the studio minutes too when only THEIR upload failed", async () => {
    // A Studio-only session practised offline: the snapshot is unchanged, so its
    // flush has nothing to say — the minutes are what did not reach the server.
    _setFlusherForTests(async () => "nothing");
    studio.flushStudioMinutes.mockResolvedValue("failed");
    await useCommunityAuth.getState().signOut();
    expect(studio.flushStudioMinutes).toHaveBeenCalledTimes(1);
    expect(accountScope.practiceHeld("ken")).toBe(true);
    expect(storage.dump()[STUDIO]).toContain("1500000"); // the day bucket is still there
    expect(notices.notify).toHaveBeenCalledWith(expect.objectContaining({ key: "practice-held" }));
  });

  it("flushes the studio minutes while the token is still this account's", async () => {
    _setFlusherForTests(async () => "nothing");
    let tokenAtFlush: string | null | undefined;
    studio.flushStudioMinutes.mockImplementation(async () => {
      tokenAtFlush = useCommunityAuth.getState().token;
      return "synced" as const;
    });
    await useCommunityAuth.getState().signOut();
    expect(tokenAtFlush).toBe("t");
    expect(accountScope.practiceHeld("ken")).toBe(false);
    expect(storage.dump()[STUDIO]).toBeUndefined();
  });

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

  it("tells a blocked account the truth: the copy waits for the approval, not the sign-in", async () => {
    useCommunityAuth.setState({ user: { ...KEN_PROFILE, consent_status: "pending" } as never });
    _setFlusherForTests(async () => "blocked");
    await useCommunityAuth.getState().signOut();
    expect(accountScope.practiceHeld("ken")).toBe(true);
    expect(storage.dump()[HISTORY]).toBe("[1]");
    expect(notices.notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("until a parent approves") }),
    );
  });

  it("uploads BEFORE the caller's revoke runs, so the session is alive for it", async () => {
    const order: string[] = [];
    _setFlusherForTests(async () => {
      order.push("flush");
      return "synced";
    });
    await useCommunityAuth.getState().signOut({
      revoke: async () => {
        order.push("revoke");
        throw new Error("offline"); // swallowed: the local session goes regardless
      },
    });
    expect(order).toEqual(["flush", "revoke"]);
    expect(useCommunityAuth.getState().token).toBeNull();
    expect(storage.dump()[HISTORY]).toBeUndefined();
  });

  it("purges outright for a deleted account, hold or no hold", async () => {
    accountScope.holdPractice("ken", "2026-01-01T00:00:00Z"); // an earlier sign-out could not upload
    const flusher = vi.fn(async (): Promise<"failed"> => "failed");
    _setFlusherForTests(flusher);
    await useCommunityAuth.getState().signOut({ purge: true });
    expect(flusher).not.toHaveBeenCalled(); // nothing to upload to
    expect(accountScope.practiceHeld("ken")).toBe(false);
    expect(storage.dump()[HISTORY]).toBeUndefined();
    expect(notices.notify).not.toHaveBeenCalled();
  });

  it("uploads the library shelf beside the practice, and purges it when that lands", async () => {
    _setFlusherForTests(async () => "synced");
    shelf.flushShelfSync.mockResolvedValue("synced");
    await useCommunityAuth.getState().signOut();
    expect(shelf.flushShelfSync).toHaveBeenCalledTimes(1);
    expect(accountScope.libraryHeld("ken")).toBe(false);
    expect(storage.dump()[FOLDERS]).toBeUndefined();
    // The scans are asked about whatever the shelf answered — the document landing says
    // nothing about the bytes — and with none waiting the library goes as before.
    expect(scans.parkUnsentScans).toHaveBeenCalledTimes(1);
    expect(notices.notify).not.toHaveBeenCalled();
  });

  it("holds the library for a scan the account has not taken, even when the shelf landed", async () => {
    // The shelf PUT is tiny and lands; the scan imported four seconds ago, or the one over
    // the auto-upload size, is on this device alone. clearAccount keeps the parked rows
    // only under the hold, so a purge without one would have taken them with the folder.
    _setFlusherForTests(async () => "synced");
    shelf.flushShelfSync.mockResolvedValue("synced");
    scans.parkUnsentScans.mockReturnValue(true);
    await useCommunityAuth.getState().signOut();
    expect(accountScope.libraryHeld("ken")).toBe(true);
    expect(storage.dump()[FOLDERS]).toBe("[]");
    expect(storage.dump()[HISTORY]).toBeUndefined();
    // …and says so: the scan, its plan, its marks and its takes stay on the device under
    // this name until the account has them. Sheet music that seems to vanish at sign-out
    // is worse than a line that repeats, and the reader can send an oversize scan now.
    expect(notices.notify).toHaveBeenCalledTimes(1);
    expect(notices.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Scans that haven't reached your account stay on this device until they do.",
        key: "practice-held",
      }),
    );
  });

  it("does not repeat the scans line under a library line that already says it stays", async () => {
    useCommunityAuth.setState({ user: { ...KEN_PROFILE, consent_status: "pending" } as never });
    _setFlusherForTests(async () => "synced");
    shelf.flushShelfSync.mockResolvedValue("blocked");
    scans.parkUnsentScans.mockReturnValue(true);
    await useCommunityAuth.getState().signOut();
    expect(notices.notify).toHaveBeenCalledTimes(1);
    expect(notices.notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Your library stays on this device until a parent approves your account." }),
    );
  });

  it("parks while the scope and token are still the account's", async () => {
    _setFlusherForTests(async () => "synced");
    shelf.flushShelfSync.mockResolvedValue("synced");
    scans.parkUnsentScans.mockImplementation(() => {
      expect(accountScope.owner()).toBe("ken");
      expect(useCommunityAuth.getState().token).toBe("t");
      return true;
    });
    await useCommunityAuth.getState().signOut();
    expect(scans.parkUnsentScans).toHaveBeenCalledTimes(1);
  });

  it("does not park for a deleted account: nothing is coming back for them", async () => {
    await useCommunityAuth.getState().signOut({ purge: true });
    expect(scans.parkUnsentScans).not.toHaveBeenCalled();
    expect(accountScope.libraryHeld("ken")).toBe(false);
  });

  it("holds the shelf and sets the unsent scans aside when the library cannot upload", async () => {
    _setFlusherForTests(async () => "synced");
    shelf.flushShelfSync.mockResolvedValue("failed");
    await useCommunityAuth.getState().signOut();
    expect(accountScope.libraryHeld("ken")).toBe(true);
    expect(storage.dump()[FOLDERS]).toBe("[]"); // still there, under ::u:ken
    expect(storage.dump()[HISTORY]).toBeUndefined(); // the practice landed, so it went
    // The scans were parked while the scope was still ken's, so their rows land under his name.
    expect(scans.parkUnsentScans).toHaveBeenCalledTimes(1);
    expect(notices.notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("Your library hasn't uploaded yet") }),
    );
  });

  it("tells a blocked account the truth about its library too", async () => {
    useCommunityAuth.setState({ user: { ...KEN_PROFILE, consent_status: "pending" } as never });
    _setFlusherForTests(async () => "synced");
    shelf.flushShelfSync.mockResolvedValue("blocked");
    await useCommunityAuth.getState().signOut();
    expect(accountScope.libraryHeld("ken")).toBe(true);
    expect(notices.notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Your library stays on this device until a parent approves your account." }),
    );
  });

  it("says one thing when both are held, and it is about the practice", async () => {
    _setFlusherForTests(async () => "failed");
    shelf.flushShelfSync.mockResolvedValue("failed");
    await useCommunityAuth.getState().signOut();
    expect(accountScope.practiceHeld("ken")).toBe(true);
    expect(accountScope.libraryHeld("ken")).toBe(true);
    expect(notices.notify).toHaveBeenCalledTimes(1);
    expect(notices.notify).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("Your practice hasn't uploaded yet") }),
    );
  });

  it("stands down when a sign-in lands while its upload is out", async () => {
    let release!: () => void;
    const flushing = new Promise<void>((started) => {
      _setFlusherForTests(() => {
        started();
        return new Promise((resolve) => (release = () => resolve("synced")));
      });
    });
    const out = useCommunityAuth.getState().signOut();
    await flushing;
    useCommunityAuth.getState().signIn("t2", { username: "gus", created_at: "2026-02-02T00:00:00Z" } as never);
    release();
    await out;
    // gus's session is intact: the stale sign-out did not clear the token or purge under his name.
    expect(useCommunityAuth.getState().token).toBe("t2");
    expect(accountScope.owner()).toBe("gus");
  });
});

describe("signIn", () => {
  it("does not adopt practice held for a previous registration of the same name", async () => {
    // The first ken could not upload at sign-out; the buckets wait under ::u:ken.
    _setFlusherForTests(async () => "failed");
    await useCommunityAuth.getState().signOut();
    expect(storage.dump()[HISTORY]).toBe("[1]");
    // Someone else registers "ken" later on the same device.
    useCommunityAuth.getState().signIn("t2", { username: "ken", created_at: "2026-09-01T00:00:00Z" } as never);
    expect(storage.dump()[HISTORY]).toBeUndefined();
    expect(accountScope.practiceHeld("ken")).toBe(false);
    expect(accountScope.owner()).toBe("ken");
  });

  it("hands the same account its held practice back", async () => {
    _setFlusherForTests(async () => "failed");
    await useCommunityAuth.getState().signOut();
    useCommunityAuth.getState().signIn("t2", KEN);
    expect(storage.dump()[HISTORY]).toBe("[1]");
    expect(accountScope.practiceHeld("ken")).toBe(true);
  });
});
