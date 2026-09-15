/**
 * Pure sync logic: normalizing the account's opaque backup, merging it with the
 * device (losing nothing, never double-counting XP), and the change signature.
 * Runs in vitest's Node environment (no localStorage — the stores degrade to
 * in-memory), so the React hook itself is not mounted — but `pushSnapshot` is a
 * plain async function over the stores, so its 409 lane is exercised directly.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/community.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/community.ts")>();
  return { ...actual, community: { ...actual.community, getState: vi.fn(), putState: vi.fn() } };
});

import { community } from "../api/community.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useHistory } from "./useHistory.ts";
import { emptyDeepBackup, type DeepBackup } from "../skins/deep/deepBackup.ts";
import { runId, type PracticeRun } from "./history.ts";
import {
  _pendingAbsorbForTests,
  absorbAnonGamify,
  normalizePersisted,
  settlePendingAbsorb,
  useGamification,
  type Persisted,
} from "./useGamification.ts";
import { PRACTICE_CHANNEL, registerRestoreChannel, useSyncStatus } from "./syncStatus.ts";
import {
  mergeSnapshots,
  normalizeSnapshot,
  pushSnapshot,
  restoredSnapshot,
  snapshotSignature,
  type PracticeSnapshot,
} from "./usePracticeSync.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? "2026-06-12T10:00:00.000Z";
  const key = over.key ?? "builtin:minuet_g";
  const overall = over.overall ?? 80;
  return {
    id: runId(date, key, overall),
    key,
    title: "Minuet in G",
    date,
    kind: "live",
    overall,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
    ...over,
  };
}

function gamify(over: Partial<Persisted> = {}): Persisted {
  return normalizePersisted(over);
}

function snap(over: Partial<PracticeSnapshot> = {}): PracticeSnapshot {
  return { runs: [], sheets: {}, gamify: gamify(), deep: emptyDeepBackup(), ...over };
}

describe("normalizeSnapshot", () => {
  it("returns null for nothing-saved-yet or garbage", () => {
    expect(normalizeSnapshot(null)).toBeNull();
    expect(normalizeSnapshot("nope")).toBeNull();
    expect(normalizeSnapshot(42)).toBeNull();
  });

  it("coerces a partial blob, filling gamification defaults", () => {
    const s = normalizeSnapshot({ runs: [run()], gamify: { xp: 500 } });
    expect(s?.runs).toHaveLength(1);
    expect(s?.sheets).toEqual({});
    expect(s?.gamify.xp).toBe(500);
    expect(s?.gamify.totals.runs).toBe(0); // default filled in
  });

  it("drops malformed runs/sheets to safe empties", () => {
    const s = normalizeSnapshot({ runs: "bad", sheets: [1, 2] });
    expect(s?.runs).toEqual([]);
    expect(s?.sheets).toEqual({});
  });
});

describe("mergeSnapshots", () => {
  it("restores the account's history into an empty device (the reinstall case)", () => {
    const device = snap();
    const account = snap({
      runs: [run({ date: "2026-06-10T10:00:00Z" }), run({ date: "2026-06-09T10:00:00Z" })],
      gamify: gamify({ xp: 1200, bestStreak: 9, unlocked: { "first-note": "2026-06-01T00:00:00Z" } }),
    });
    const merged = mergeSnapshots(device, account);
    expect(merged.runs).toHaveLength(2);
    expect(merged.gamify.xp).toBe(1200);
    expect(merged.gamify.bestStreak).toBe(9);
    expect(merged.gamify.unlocked["first-note"]).toBe("2026-06-01T00:00:00Z");
  });

  it("keeps the larger XP and unions badges across two real histories", () => {
    const a = snap({ gamify: gamify({ xp: 800, unlocked: { "ten-runs": "2026-05-01T00:00:00Z" } }) });
    const b = snap({ gamify: gamify({ xp: 500, unlocked: { "night-owl": "2026-05-02T00:00:00Z" } }) });
    const merged = mergeSnapshots(a, b);
    expect(merged.gamify.xp).toBe(800);
    expect(Object.keys(merged.gamify.unlocked).sort()).toEqual(["night-owl", "ten-runs"]);
  });

  it("marks restored runs as already counted, so XP can't be re-awarded", () => {
    // Account has a fresh run but a stale lastSync (the danger case): the merge
    // must bump lastSync past the newest run so the engine won't recount it.
    const account = snap({
      runs: [run({ date: "2026-06-15T10:00:00Z" })],
      gamify: gamify({ xp: 999, lastSync: "" }),
    });
    const merged = mergeSnapshots(snap(), account);
    expect(merged.gamify.lastSync >= "2026-06-15T10:00:00Z").toBe(true);
  });
});

describe("snapshotSignature", () => {
  it("changes on a real change and is stable otherwise", () => {
    const base = snap({ runs: [run()], gamify: gamify({ xp: 100 }) });
    expect(snapshotSignature(base)).toBe(snapshotSignature(snap({ runs: [run()], gamify: gamify({ xp: 100 }) })));
    expect(snapshotSignature(base)).not.toBe(snapshotSignature(snap({ runs: [run()], gamify: gamify({ xp: 200 }) })));
  });

  it("changes when a run's note is written, edited or cleared", () => {
    // Editing a note leaves every run id untouched, so an id-only signature
    // would read as "nothing changed" and the note would never reach the
    // account — the one way a note can be lost while every store holds it.
    const bare = snapshotSignature(snap({ runs: [run()] }));
    const noted = snapshotSignature(snap({ runs: [run({ note: "shift was late" })] }));
    const edited = snapshotSignature(snap({ runs: [run({ note: "shift was early" })] }));
    expect(noted).not.toBe(bare);
    expect(edited).not.toBe(noted);
    expect(snapshotSignature(snap({ runs: [run()] }))).toBe(bare); // cleared → back to bare
  });
});

describe("mergeSnapshots", () => {
  it("keeps a note the account backup has and the device does not", () => {
    const device = snap({ runs: [run()] });
    const account = snap({ runs: [run({ note: "watch the bow hold" })] });
    expect(mergeSnapshots(device, account).runs[0].note).toBe("watch the bow hold");
    expect(mergeSnapshots(account, device).runs[0].note).toBe("watch the bow hold");
  });
});

describe("what the pull leaves on the device", () => {
  // The sign-out purged the account's local copy, so the claim was answered on an
  // empty store while the backup (900 XP) was still on its way: the bucket is parked.
  const account = gamify({ xp: 900, questsDone: 12, totals: { ...gamify().totals, runs: 40 } });
  const bucket = gamify({ xp: 80, questsDone: 2, totals: { ...gamify().totals, runs: 3 } });

  beforeEach(() => {
    useGamification.getState().hydrate(gamify());
    useSyncStatus.setState({ restored: {} });
    registerRestoreChannel(PRACTICE_CHANNEL);
    settlePendingAbsorb(gamify());
  });

  it("adds a bucket claimed before the pull to the account it restores", () => {
    absorbAnonGamify(JSON.stringify(bucket));
    expect(_pendingAbsorbForTests()?.xp).toBe(80);
    const merged = restoredSnapshot(snap({ gamify: gamify(useGamification.getState()) }), snap({ gamify: account }));
    // The merge alone is "the larger wins" — 900 — and would leave the afternoon
    // parked for ever; the restore has to land it, once.
    expect(merged.gamify.xp).toBe(980);
    expect(merged.gamify.questsDone).toBe(14);
    expect(merged.gamify.totals.runs).toBe(43);
    expect(_pendingAbsorbForTests()).toBeNull();
    expect(restoredSnapshot(merged, snap({ gamify: account })).gamify.xp).toBe(980);
  });

  it("lands the bucket on an account with nothing saved yet, too", () => {
    absorbAnonGamify(JSON.stringify(bucket));
    expect(restoredSnapshot(snap(), null).gamify.xp).toBe(80);
  });

  it("is the plain merge when nothing is parked", () => {
    const merged = restoredSnapshot(snap({ gamify: gamify({ xp: 100 }) }), snap({ gamify: account }));
    expect(merged.gamify.xp).toBe(900);
  });
});

describe("The Deep rides the account backup", () => {
  const ledger = (over: Partial<DeepBackup["ledger"]>): DeepBackup => ({
    ...emptyDeepBackup(),
    ledger: { ...emptyDeepBackup().ledger, ...over },
  });

  it("fills an empty ledger for an account backed up before v2", () => {
    // A v1 blob has no `deep` key at all; it must read as empty rather than
    // undefined, or applying it would blow up on a real device.
    const s = normalizeSnapshot({ runs: [run()], gamify: { xp: 500 } });
    expect(s?.deep).toEqual(emptyDeepBackup());
  });

  it("carries the hatch across devices — the whole point", () => {
    // The device is fresh (nothing seen); the account remembers the hatch.
    const fresh = snap();
    const account = snap({ deep: ledger({ adopted: "2026-01-01", hatchSeen: true, collected: ["h1"] }) });
    const merged = mergeSnapshots(fresh, account);
    expect(merged.deep.ledger.hatchSeen).toBe(true);
    expect(merged.deep.ledger.collected).toEqual(["h1"]);
  });

  it("pushes when a retrieval plays, so the other device won't replay it", () => {
    const before = snapshotSignature(snap());
    const after = snapshotSignature(snap({ deep: ledger({ collected: ["h5"] }) }));
    expect(after).not.toBe(before);
  });
});

describe("pushSnapshot on a 409", () => {
  it("keeps a run recorded while the re-pull was in flight", async () => {
    // The 409 lane re-pulls the account and applies the merge over the device
    // wholesale. It used to merge the snapshot captured BEFORE the put, so a run
    // graded during those two round-trips was replaced away — gone from history,
    // its XP never paid, and absent from the next upload.
    const inFlight = run({ date: "2026-06-20T10:00:00.000Z" });
    useHistory.getState().hydrate([], {});
    useCommunityAuth.setState({ token: "tok" }); // still this account's session throughout
    const stale = snap();

    vi.mocked(community.putState)
      .mockImplementationOnce(async () => {
        useHistory.getState().hydrate([inFlight], {}); // the run lands mid-request
        throw Object.assign(new Error("conflict"), { status: 409 });
      })
      .mockImplementationOnce(async () => ({ updated_at: "2026-06-20T10:00:01Z", version: 8 }));
    vi.mocked(community.getState).mockResolvedValueOnce({
      data: { runs: [run({ date: "2026-06-19T10:00:00.000Z" })], sheets: {}, gamify: {}, deep: {} },
      updated_at: "2026-06-19T10:00:00Z",
      version: 7,
    });

    await pushSnapshot("tok", stale, { current: 1 }, { current: null });

    const ids = useHistory.getState().runs.map((r) => r.id);
    expect(ids).toContain(inFlight.id); // the run survived the merge…
    expect(ids).toHaveLength(2); // …and the account's own run came back with it
  });
});
