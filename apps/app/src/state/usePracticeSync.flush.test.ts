/**
 * The sign-out flush, driven for real: the transport is written against plain refs
 * (SyncRefs) precisely so the flusher the hook installs — not a stand-in for it —
 * can be run here without mounting React. What matters is the answer it gives the
 * purge, because "nothing" or "synced" is what lets clearAccount erase the device's
 * copy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/community.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/community.ts")>();
  return { ...actual, community: { ...actual.community, getState: vi.fn(), putState: vi.fn() } };
});
// The strike counter is persisted, and there is no storage here — so the calls that
// would move it are what the restore's tests can see.
vi.mock("./useCommunityAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useCommunityAuth.ts")>();
  return { ...actual, clearAuthStrikes: vi.fn(), noteAuthStrike: vi.fn(() => 1) };
});

import { ApiError, community } from "../api/community.ts";
import { runId, type PracticeRun } from "./history.ts";
import { clearAuthStrikes, noteAuthStrike, useCommunityAuth } from "./useCommunityAuth.ts";
import { useHistory } from "./useHistory.ts";
import {
  localSnapshot,
  makeFlusher,
  newSyncRefs,
  nextRestoreStep,
  pushSnapshot,
  restoreOnce,
  snapshotSignature,
  startUpload,
  type SyncRefs,
} from "./usePracticeSync.ts";

const TOKEN = "t";

function run(date: string): PracticeRun {
  return {
    id: runId(date, "builtin:minuet_g", 80),
    key: "builtin:minuet_g",
    title: "Minuet in G",
    date,
    kind: "live",
    overall: 80,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
  };
}

/** A promise whose fate the test decides — the request that is "still on the wire". */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function apiError(status: number, headers: Record<string, string> = {}): ApiError {
  return new ApiError(`API ${status}`, new Response(null, { status, headers }));
}

/** Refs as they stand after a restore for TOKEN: the device and the server agree. */
function restoredRefs(): SyncRefs {
  const refs = newSyncRefs();
  refs.restoredFor.current = TOKEN;
  refs.lastSig.current = snapshotSignature(localSnapshot());
  refs.version.current = 1;
  return refs;
}

const getState = vi.mocked(community.getState);
const putState = vi.mocked(community.putState);

beforeEach(() => {
  vi.clearAllMocks();
  useHistory.getState().hydrate([], {});
  useCommunityAuth.setState({ token: TOKEN, user: { username: "ken" } as never });
});

afterEach(() => {
  useCommunityAuth.setState({ token: null, user: null });
});

describe("the sign-out flusher", () => {
  it("refuses to push before the restore for its token has landed", async () => {
    const refs = newSyncRefs();
    expect(await makeFlusher(TOKEN, refs, () => {})()).toBe("failed");
    expect(putState).not.toHaveBeenCalled();
  });

  it("waits for a push already on the wire, and answers for how it ended", async () => {
    const refs = restoredRefs();
    // A run lands; the debounce fires and its PUT hangs — exactly the moment the
    // player taps Sign out.
    useHistory.getState().record(run("2026-09-13T10:00:00.000Z"));
    const wire = deferred<{ updated_at: string; version: number }>();
    putState.mockReturnValueOnce(wire.promise);
    const snap = localSnapshot();
    refs.lastSig.current = snapshotSignature(snap);
    void startUpload(TOKEN, snap, refs);
    expect(refs.inflight.current).not.toBeNull();

    // The signature matches what was pushed — the old flusher stopped here and said
    // "nothing", and the purge ran while the request was still out.
    const answer = makeFlusher(TOKEN, refs, () => {})();
    wire.reject(new Error("Can't reach the practice server."));
    expect(await answer).toBe("failed");
    expect(refs.inflight.current).toBeNull();
  });

  it("lets the purge go once the pending push has actually landed", async () => {
    const refs = restoredRefs();
    useHistory.getState().record(run("2026-09-13T10:00:00.000Z"));
    const wire = deferred<{ updated_at: string; version: number }>();
    putState.mockReturnValueOnce(wire.promise);
    const snap = localSnapshot();
    refs.lastSig.current = snapshotSignature(snap);
    void startUpload(TOKEN, snap, refs);
    const answer = makeFlusher(TOKEN, refs, () => {})();
    wire.resolve({ updated_at: "now", version: 2 });
    expect(await answer).toBe("nothing");
    expect(putState).toHaveBeenCalledTimes(1);
  });

  it("pushes what the debounce has not sent yet, and cancels that debounce", async () => {
    const refs = restoredRefs();
    useHistory.getState().record(run("2026-09-13T10:00:00.000Z"));
    putState.mockResolvedValueOnce({ updated_at: "now", version: 2 });
    const cancel = vi.fn();
    expect(await makeFlusher(TOKEN, refs, cancel)()).toBe("synced");
    expect(cancel).toHaveBeenCalled();
    expect(putState).toHaveBeenCalledTimes(1);
    expect(refs.version.current).toBe(2);
  });

  it("tells a consent refusal apart from a failure the next sign-in can fix", async () => {
    const refs = restoredRefs();
    useHistory.getState().record(run("2026-09-13T10:00:00.000Z"));
    putState.mockRejectedValueOnce(apiError(403, { "X-Consent-Required": "parental_consent_required" }));
    expect(await makeFlusher(TOKEN, refs, () => {})()).toBe("blocked");
    putState.mockRejectedValueOnce(apiError(401));
    expect(await makeFlusher(TOKEN, refs, () => {})()).toBe("failed");
  });
});

describe("a push that outlives its session", () => {
  it("does not merge the account's backup into whoever's stores are live now", async () => {
    const refs = restoredRefs();
    const snap = localSnapshot();
    putState.mockRejectedValueOnce(apiError(409));
    // Another device wrote first; the re-pull carries the account's whole history…
    getState.mockResolvedValueOnce({
      data: { runs: [run("2026-09-01T10:00:00.000Z")], sheets: {} },
      updated_at: "then",
      version: 7,
    });
    // …and by the time it arrives the sign-out has gone through: the stores are the
    // anonymous device's.
    useCommunityAuth.setState({ token: null, user: null });
    await expect(pushSnapshot(TOKEN, snap, refs.version, refs.lastSig)).rejects.toThrow(/signed out/);
    expect(useHistory.getState().runs).toEqual([]);
    expect(putState).toHaveBeenCalledTimes(1);
  });
});

describe("restoreOnce", () => {
  it("opens the gate and seeds the server once the pull has landed", async () => {
    const refs = newSyncRefs();
    getState.mockResolvedValueOnce({ data: null, updated_at: null, version: 0 });
    putState.mockResolvedValueOnce({ updated_at: "now", version: 1 });
    expect(await restoreOnce(TOKEN, refs, () => false)).toBe("restored");
    expect(refs.restoredFor.current).toBe(TOKEN);
    expect(refs.version.current).toBe(1);
  });

  it("asks again when the server cannot be reached, without opening the gate", async () => {
    const refs = newSyncRefs();
    getState.mockRejectedValueOnce(new Error("Can't reach the practice server."));
    expect(await restoreOnce(TOKEN, refs, () => false)).toBe("retry");
    expect(refs.restoredFor.current).toBeNull();
  });

  it("ends a run of strikes when the pull lands, so one blip is never one strike from retiring the session", async () => {
    // The counter is of CONSECUTIVE rejections. A restore that lands is the server
    // accepting the token, and must reset it the way the Community tab's own
    // re-validation does — otherwise a lone transient 401 stays on the books and the
    // next one, weeks later, retires a live session.
    const refs = newSyncRefs();
    getState.mockResolvedValueOnce({ data: null, updated_at: null, version: 0 });
    putState.mockResolvedValueOnce({ updated_at: "now", version: 1 });
    expect(await restoreOnce(TOKEN, refs, () => false)).toBe("restored");
    expect(clearAuthStrikes).toHaveBeenCalledTimes(1);
    expect(noteAuthStrike).not.toHaveBeenCalled();
    // A pull that did not land clears nothing.
    vi.mocked(clearAuthStrikes).mockClear();
    getState.mockRejectedValueOnce(apiError(401));
    await restoreOnce(TOKEN, refs, () => false);
    getState.mockRejectedValueOnce(new Error("Can't reach the practice server."));
    await restoreOnce(TOKEN, refs, () => false);
    expect(clearAuthStrikes).not.toHaveBeenCalled();
  });

  it("tells a rejected token apart from an unreachable server", async () => {
    // A 401 is the server answering, and saying the session is dead; retrying it every
    // eight seconds for as long as the app is open restores nothing.
    const refs = newSyncRefs();
    getState.mockRejectedValueOnce(apiError(401));
    expect(await restoreOnce(TOKEN, refs, () => false)).toBe("rejected");
    expect(refs.restoredFor.current).toBeNull();
    // Any other refusal is still just "try later".
    getState.mockRejectedValueOnce(apiError(503));
    expect(await restoreOnce(TOKEN, refs, () => false)).toBe("retry");
  });
});

describe("nextRestoreStep", () => {
  it("backs off an unreachable server rather than polling at a fixed rate", () => {
    const waits = [0, 1, 2, 3, 4, 5, 6].map((n) => nextRestoreStep("retry", n, () => 0));
    expect(waits).toEqual([8000, 16000, 32000, 64000, 120000, 120000, 120000]);
  });

  it("signs a dead token out once the server has rejected it enough times, not before", () => {
    // The first strike is not conclusive (a cold start, a replica without the session);
    // the loop asks once more, and the second rejection retires the session.
    let strikes = 0;
    const strike = () => ++strikes;
    expect(nextRestoreStep("rejected", 0, strike)).toBe(8000);
    expect(nextRestoreStep("rejected", 1, strike)).toBe("signOut");
  });

  it("does nothing after a restore that landed or a sign-in that is over", () => {
    expect(nextRestoreStep("restored", 0, () => 9)).toBeNull();
    expect(nextRestoreStep("stale", 0, () => 9)).toBeNull();
  });
});
