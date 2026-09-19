/**
 * Quests and run counters across two devices that practised apart.
 *
 * The account used to keep whichever device's count was larger and drop the
 * other's. Now the quest ledger and the run list are unioned and the counts are
 * read off them, behind a banked checkpoint; these tests pin the cases that
 * matter — both devices count, the same quest pays once, a pruned key is never
 * re-paid, and a build without the ledger cannot erase or double what a newer
 * one holds.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { emptyDeepBackup } from "../skins/deep/deepBackup.ts";
import { runId, type PracticeRun } from "./history.ts";
import { PRACTICE_CHANNEL, registerRestoreChannel, useSyncStatus } from "./syncStatus.ts";
import {
  absorbAnonGamify,
  mergePersisted,
  normalizePersisted,
  settlePendingAbsorb,
  useGamification,
  type Persisted,
} from "./useGamification.ts";
import { mergeSnapshots, restoredSnapshot, type PracticeSnapshot } from "./usePracticeSync.ts";

function run(date: string, key = "builtin:minuet_g", overall = 80): PracticeRun {
  return {
    id: runId(date, key, overall),
    key,
    title: "Minuet in G",
    date,
    kind: "live",
    overall,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
  };
}

function snap(over: Partial<PracticeSnapshot> = {}): PracticeSnapshot {
  return { runs: [], sheets: {}, gamify: normalizePersisted(null), deep: emptyDeepBackup(), ...over };
}

/** Both orders, because the merge runs on both devices with itself first. */
function bothWays(a: Persisted, b: Persisted, check: (m: Persisted) => void): void {
  check(mergePersisted(a, b));
  check(mergePersisted(b, a));
}

beforeEach(() => {
  useGamification.setState({ ...normalizePersisted(null), celebrations: [] });
  useSyncStatus.setState({ restored: {} });
  settlePendingAbsorb(normalizePersisted(null));
});

describe("quests cleared on two devices", () => {
  // The account as both devices last saw it: ten quests banked behind the
  // window, one still in the ledger.
  const account = normalizePersisted({
    questsBanked: 10,
    questsFrom: "2026-07-01",
    awarded: ["2026-09-01:warmup"],
    questsDone: 11,
  });
  const cleared = (base: Persisted, ...keys: string[]): Persisted => ({
    ...base,
    awarded: [...base.awarded, ...keys],
    questsDone: base.questsDone + keys.length,
  });

  it("pays a quest each device cleared apart, once each", () => {
    const phone = cleared(account, "2026-09-19:warmup");
    const ipad = cleared(account, "2026-09-19:scale-day");
    bothWays(phone, ipad, (m) => {
      expect(m.questsDone).toBe(13);
      expect(m.awarded).toEqual(["2026-09-01:warmup", "2026-09-19:scale-day", "2026-09-19:warmup"]);
      expect(m.questsBanked).toBe(10);
    });
  });

  it("pays the same dated quest once when both devices cleared it", () => {
    const phone = cleared(account, "2026-09-19:warmup");
    const ipad = cleared(account, "2026-09-19:warmup");
    bothWays(phone, ipad, (m) => {
      expect(m.questsDone).toBe(12);
      expect(m.awarded).toEqual(["2026-09-01:warmup", "2026-09-19:warmup"]);
    });
  });

  it("banks a key older than the window and never pays it again", () => {
    // Forty-nine days old on the 19th: the ledger lets go of it, the bank keeps it.
    useGamification.getState().hydrate(cleared(account, "2026-08-01:warmup"));
    useGamification.getState().sync([], new Date(2026, 8, 19, 12));
    const pruned = useGamification.getState();
    expect(pruned.awarded).not.toContain("2026-08-01:warmup");
    expect(pruned.awarded).toContain("2026-09-01:warmup");
    expect(pruned.questsBanked).toBe(11);
    expect(pruned.questsDone).toBe(12);
    expect(pruned.questsFrom).toBe("2026-08-10");
    // A copy that still holds the key in its ledger (it has not synced in a
    // while) brings it back to the merge: it is behind the bank's bound on both
    // sides now, so it is compared, not added.
    const stale = cleared(account, "2026-08-01:warmup");
    bothWays(pruned, stale, (m) => {
      expect(m.questsDone).toBe(12);
      expect(m.awarded).not.toContain("2026-08-01:warmup");
    });
  });

  it("reads a snapshot from a build without the ledger back into a bank and a ledger", () => {
    // Five quests paid over time, the two newest keys kept: three sit behind
    // the oldest kept key.
    const old = normalizePersisted({ questsDone: 5, awarded: ["2026-09-18:warmup", "2026-09-19:warmup"] });
    expect(old.questsFrom).toBe("2026-09-18:warmup");
    expect(old.questsBanked).toBe(3);
    expect(old.questsDone).toBe(5);
    // Two devices that never met, merged by an old build: the larger count was
    // kept, the keys were unioned. The keys are the truth.
    const unmet = normalizePersisted({ questsDone: 1, awarded: ["2026-09-18:warmup", "2026-09-19:warmup"] });
    expect(unmet.questsBanked).toBe(0);
    expect(unmet.questsDone).toBe(2);
  });

  it("bounds a snapshot from before the ledger that has a count but no keys", () => {
    // The phone's ledger had emptied (no quest in forty days) with five banked,
    // and an older build echoed the count with the empty list and no bound. A
    // quest needs the day's runs, so the count can cover no key dated after
    // the echo's last run: the bound sits just past that day — never below
    // every key, which would read the count as older than keys the other
    // device still holds in its ledger and pay them twice.
    const echo = normalizePersisted({ questsDone: 5, awarded: [], lastSync: "2026-09-19T12:00:00.000Z" });
    expect(echo.questsFrom).toBe("2026-09-20");
    expect(echo.questsBanked).toBe(5);
    expect(echo.questsDone).toBe(5);
    // The other device still holds two of those five in its ledger: bounded,
    // they are compared with the count, not added on top of it.
    const device = normalizePersisted({
      questsBanked: 3, questsFrom: "2026-08-10", awarded: ["2026-09-18:warmup", "2026-09-19:warmup"], questsDone: 5,
    });
    bothWays(echo, device, (m) => expect(m.questsDone).toBe(5));
    // A count with no last run has paid no quest: nothing to bound by, and no
    // key it could double-pay.
    expect(normalizePersisted({ questsDone: 12 }).questsFrom).toBe("");
  });

  it("does not let an echo from a build without the ledger erase or double the newer device's quests", () => {
    // The phone (this build) pushed ten banked; the iPad (an older build) pulled
    // that, and each then cleared one quest apart. The iPad echoes its count as
    // a plain number and its ledger without the bank or its bound.
    const phone = cleared(normalizePersisted({ questsBanked: 10, questsFrom: "2026-08-10", questsDone: 10 }), "2026-09-18:warmup");
    const echo = normalizePersisted({ questsDone: 11, awarded: ["2026-09-19:warmup"] });
    bothWays(phone, echo, (m) => {
      expect(m.questsDone).toBe(12); // ten, plus one on each device
      expect(m.questsBanked).toBe(11); // the phone's key fell behind the echo's bound and was banked
      expect(m.awarded).toEqual(["2026-09-19:warmup"]);
    });
    // The iPad pulled AFTER the phone's quest and then cleared its own: its echoed
    // count already includes the phone's key. Counted from the keys, that key pays
    // once — the echoed total is never added to anything.
    const later = normalizePersisted({ questsDone: 12, awarded: ["2026-09-18:warmup", "2026-09-19:warmup"] });
    bothWays(phone, later, (m) => expect(m.questsDone).toBe(12));
  });
});

describe("run counters on two devices", () => {
  const shared = [run("2026-09-10T10:00:00.000Z"), run("2026-09-11T10:00:00.000Z"), run("2026-09-12T10:00:00.000Z")];
  const counted = (runs: PracticeRun[]): Persisted => {
    useGamification.setState({ ...normalizePersisted(null), celebrations: [] });
    useGamification.getState().sync(runs, new Date("2026-09-19T12:00:00.000Z"));
    return normalizePersisted(useGamification.getState());
  };

  it("counts a run each device recorded apart", () => {
    const phone = snap({ runs: [...shared, run("2026-09-18T10:00:00.000Z")] });
    phone.gamify = counted(phone.runs);
    const ipad = snap({ runs: [...shared, run("2026-09-19T09:00:00.000Z")] });
    ipad.gamify = counted(ipad.runs);
    expect(phone.gamify.totals.runs).toBe(4);
    for (const [a, b] of [
      [phone, ipad],
      [ipad, phone],
    ]) {
      const m = mergeSnapshots(a, b);
      expect(m.runs).toHaveLength(5);
      expect(m.gamify.totals.runs).toBe(5);
      expect(m.gamify.totals.greens).toBe(25);
      expect(m.gamify.totals.liveRuns).toBe(5);
    }
  });

  it("moves the checkpoint only once the list is deep enough, and counts the same either side of it", () => {
    const many: PracticeRun[] = [];
    for (let i = 0; i < 130; i++) many.push(run(new Date(Date.UTC(2026, 3, 1 + Math.floor(i / 5), 8 + (i % 5))).toISOString()));
    const g = counted(many);
    expect(g.totals.runs).toBe(130);
    expect(g.runsBase.runs).toBe(30);
    expect(g.runsThrough).toBe(many[29].date);
    // A second sync over the same list changes nothing.
    useGamification.getState().sync(many, new Date("2026-09-19T12:00:00.000Z"));
    expect(useGamification.getState().totals.runs).toBe(130);
    expect(useGamification.getState().runsBase.runs).toBe(30);
  });

  it("lets a deleted run leave the count, and counts it once if a union brings it back", () => {
    // Three runs counted; the middle one is deleted from the history panel and
    // the engine re-syncs the shorter list. The run is in front of the
    // checkpoint, so it simply leaves the window: two, with nothing banked.
    const g = counted(shared);
    useGamification.getState().hydrate(g);
    const kept = shared.filter((r) => r.id !== shared[1].id);
    useGamification.getState().sync(kept, new Date("2026-09-19T12:00:00.000Z"));
    const after = normalizePersisted(useGamification.getState());
    expect(after.totals.runs).toBe(2);
    expect(after.runsBase.runs).toBe(0);
    // The other device (or the server, on a re-pull) still holds all three, and
    // the run list merges as a union with no tombstones: the run comes back and
    // is counted once — three, whichever side asks. Banking what the deletion
    // took out of the window would have made this four, and one more with every
    // delete-and-merge cycle.
    const device = snap({ runs: kept, gamify: after });
    const other = snap({ runs: shared, gamify: g });
    for (const [a, b] of [
      [device, other],
      [other, device],
    ]) {
      const m = mergeSnapshots(a, b);
      expect(m.runs).toHaveLength(3);
      expect(m.gamify.totals.runs).toBe(3);
      expect(m.gamify.totals.greens).toBe(15);
      expect(m.gamify.runsBase.runs).toBe(0);
    }
  });

  it("keeps what is behind the checkpoint when a run there is deleted", () => {
    // A hundred and thirty runs put the checkpoint thirty in; deleting the very
    // first run takes nothing off the count, because the base is a bank that
    // only grows — a run counted there is counted for good.
    const many: PracticeRun[] = [];
    for (let i = 0; i < 130; i++) many.push(run(new Date(Date.UTC(2026, 3, 1 + Math.floor(i / 5), 8 + (i % 5))).toISOString()));
    const g = counted(many);
    useGamification.getState().hydrate(g);
    useGamification.getState().sync(many.slice(1), new Date("2026-09-19T12:00:00.000Z"));
    expect(useGamification.getState().totals.runs).toBe(130);
    expect(useGamification.getState().runsBase.runs).toBe(30);
  });

  it("reads a snapshot from a build without the checkpoint as a base up to its lastSync", () => {
    const old = normalizePersisted({ totals: { ...normalizePersisted(null).totals, runs: 7, greens: 30 }, lastSync: "2026-09-12T10:00:00.000Z" });
    expect(old.runsBase.runs).toBe(7);
    expect(old.runsBase.greens).toBe(30);
    expect(old.runsThrough).toBe("2026-09-12T10:00:00.000Z");
    // Merged with a device that has since recorded a run: the echoed base plus
    // the run in the window, not the larger of two pictures.
    const device = snap({ runs: [...shared, run("2026-09-18T10:00:00.000Z")] });
    device.gamify = counted(device.runs);
    device.gamify = { ...device.gamify, runsBase: { ...device.gamify.runsBase, runs: 3 }, runsThrough: "2026-09-12T10:00:00.000Z" };
    const m = mergeSnapshots(device, snap({ runs: shared, gamify: old }));
    expect(m.gamify.totals.runs).toBe(8);
  });
});

describe("a claimed bucket and the run list", () => {
  it("is added once, not counted on the device's side of the merge as well", () => {
    registerRestoreChannel(PRACTICE_CHANNEL);
    // The account has one run; the signed-out afternoon on this device had three,
    // all OLDER than the account's checkpoint, so they sit behind it.
    const account = normalizePersisted({
      totals: { ...normalizePersisted(null).totals, runs: 1, liveRuns: 1 },
      lastSync: "2026-06-11T20:00:00.000Z",
    });
    const anonRuns = [run("2026-06-10T10:00:00.000Z"), run("2026-06-10T11:00:00.000Z"), run("2026-06-10T12:00:00.000Z")];
    const bucket = normalizePersisted({ totals: { ...normalizePersisted(null).totals, runs: 3, liveRuns: 3 }, lastSync: "2026-06-10T12:00:00.000Z" });
    // Claimed on the purged scope, before the pull: parked, with its runs in history.
    absorbAnonGamify(JSON.stringify(bucket), anonRuns);
    useGamification.getState().sync(anonRuns, new Date("2026-06-12T09:00:00.000Z"));
    expect(useGamification.getState().totals.runs).toBe(3); // honest: they are on the device
    // The pull lands.
    const local = snap({ runs: anonRuns, gamify: normalizePersisted(useGamification.getState()) });
    const merged = restoredSnapshot(local, snap({ runs: [run("2026-06-11T20:00:00.000Z")], gamify: account }));
    expect(merged.runs).toHaveLength(4);
    expect(merged.gamify.totals.runs).toBe(4);
    expect(merged.gamify.totals.liveRuns).toBe(4);
    // …and the engine, folding the same list, agrees.
    useGamification.getState().hydrate(merged.gamify);
    useGamification.getState().sync(merged.runs, new Date("2026-06-12T09:00:00.000Z"));
    expect(useGamification.getState().totals.runs).toBe(4);
  });
});
