import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The clock's survival across a swipe-out, tested against a fake native
 * filesystem (the durable tier is device-only — see studioMirror).
 *
 * What this pins down is the bug it was written for: iOS may drop the WebView's
 * localStorage when the app is force-quit, and the studio came back reading
 * "practised today 0:00" and counted the day a second time. The minutes were
 * never lost — they had been pushed to the account — but the phone could only
 * get them back over the network, and the number it showed until then was wrong.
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
    rename: ({ from, to }: { from: string; to: string }) => {
      if (!files.has(from)) return Promise.reject(new Error("ENOENT"));
      files.set(to, files.get(from)!);
      files.delete(from);
      return Promise.resolve();
    },
  },
}));
vi.mock("../api/student.ts", () => ({ recordStudioSession: vi.fn().mockResolvedValue(true) }));

import { accountScope } from "./accountScope.ts";
import { emptyTotals, todayMs } from "./studioTime.ts";
import { hydrateFromMirror, useStudioSession } from "./useStudioSession.ts";

const settle = () => new Promise((r) => setTimeout(r, 0));

/** What a force-quit can do to a WebView: the storage goes, the process restarts
 *  with an empty store, and only the durable copy is still standing.
 *
 *  There is no localStorage in this runner at all, which is the scenario itself:
 *  every assertion below runs against a store whose localStorage tier is doing
 *  nothing — so it is the durable copy alone that answers, exactly as on a phone
 *  that lost (or could never write) its WebView storage. */
function restartWithNoWebViewStorage(): void {
  useStudioSession.setState({ totals: emptyTotals(), breakTotals: emptyTotals() });
}

beforeEach(() => {
  files.clear();
  accountScope.switchTo(null);
  restartWithNoWebViewStorage();
});

describe("useStudioSession — the durable copy of practice time", () => {
  it("puts today's practice back on the clock after the storage is dropped", async () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(15 * 60_000);
    useStudioSession.getState().flush(); // backgrounding — what a swipe-out does first
    await settle();

    restartWithNoWebViewStorage();
    expect(todayMs(useStudioSession.getState().totals)).toBe(0);

    await hydrateFromMirror();
    expect(todayMs(useStudioSession.getState().totals)).toBe(15 * 60_000);
    expect(useStudioSession.getState().totals.lifetimeMs).toBe(15 * 60_000);
  });

  it("keeps the day's break time too", async () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().startBreak();
    useStudioSession.getState().resume(); // banks the break, forces a flush
    await settle();
    const banked = useStudioSession.getState().breakTotals.lifetimeMs;

    restartWithNoWebViewStorage();
    await hydrateFromMirror();
    expect(useStudioSession.getState().breakTotals.lifetimeMs).toBe(banked);
  });

  it("never shrinks what the device already has", async () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(5 * 60_000);
    useStudioSession.getState().flush();
    await settle();
    // The session carried on after that write — the mirror is a minute behind.
    useStudioSession.getState().accrue(10 * 60_000);

    await hydrateFromMirror();
    expect(todayMs(useStudioSession.getState().totals)).toBe(15 * 60_000);
  });

  it("takes the mirror with it when the account is renamed", async () => {
    accountScope.switchTo("ken");
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(15 * 60_000);
    useStudioSession.getState().flush();
    await settle();
    expect(files.size).toBe(1);

    accountScope.rename("ken", "kenny");
    await settle();

    // One file, under the NEW name: the renamed account can still read its minutes…
    expect(files.size).toBe(1);
    restartWithNoWebViewStorage();
    await hydrateFromMirror();
    expect(todayMs(useStudioSession.getState().totals)).toBe(15 * 60_000);

    // …and signing out leaves nothing behind. Without the rename hook the file
    // stayed under u<hash("ken")>, which no purge ever asks for again.
    accountScope.switchTo(null);
    await settle();
    expect(files.size).toBe(0);
  });

  it("re-reads it, unchanged, however many times it is asked", async () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(15 * 60_000);
    useStudioSession.getState().flush();
    await settle();

    restartWithNoWebViewStorage();
    await hydrateFromMirror();
    const once = useStudioSession.getState().totals;
    await hydrateFromMirror();
    // Identity, not just equality: a repeat restore must not re-render the app.
    expect(useStudioSession.getState().totals).toBe(once);
  });
});

describe("useStudioSession — the durable copy follows its owner", () => {
  it("moves the file on a username change, so the sign-out purge finds it", async () => {
    accountScope.switchTo("ken");
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(15 * 60_000);
    useStudioSession.getState().flush();
    await settle();
    expect(files.size).toBe(1);

    accountScope.rename("ken", "kenny");
    await settle();
    useStudioSession.getState().flush(); // the clock keeps writing, now under the new name
    await settle();

    // ONE file, not two: the rename moved it rather than leaving an orphan under
    // the old name — which is the file the sign-out purge would otherwise delete,
    // while the live one stayed on the device for the next holder of that username.
    expect(files.size).toBe(1);
    await hydrateFromMirror();
    expect(todayMs(useStudioSession.getState().totals)).toBe(15 * 60_000);

    accountScope.switchTo(null); // sign-out
    await settle();
    expect(files.size).toBe(0);
  });

  it("does not fold one scope's minutes into another that switched in mid-read", async () => {
    // Boot after iOS evicted the WebView's localStorage: the profile key is gone
    // with it, so accountScope resolves ANONYMOUS and the module-load hydrate reads
    // the signed-out pile — the minutes practised on this shared device by whoever
    // had it before. useCommunityAuth.hydrate then restores the account from the
    // Keychain and re-points the scope, and if that lands while the Filesystem read
    // is still in flight, those day buckets used to be max-merged into the account's
    // totals, persisted under its name and pushed to its weekly leaderboard.
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(42 * 60_000); // the anonymous pile
    useStudioSession.getState().flush();
    await settle();
    restartWithNoWebViewStorage();

    const reading = hydrateFromMirror(); // …started under the anonymous scope
    accountScope.switchTo("ken"); // …and the Keychain answers mid-read
    await reading;
    await settle();

    expect(todayMs(useStudioSession.getState().totals)).toBe(0);
    // …and the anonymous mirror is untouched, so the claim prompt can still ask
    // whether that practice belongs to this account.
    accountScope.switchTo(null);
    await hydrateFromMirror();
    expect(todayMs(useStudioSession.getState().totals)).toBe(42 * 60_000);
  });
});
