/**
 * Store-level behaviour: sync must be idempotent (XP pays once per run and
 * per quest), survive history clears, and queue celebrations. Runs without
 * localStorage (the guarded pattern degrades to in-memory) — vitest's Node
 * environment exercises exactly that path.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { restoreOffer, runId, type PracticeRun } from "./history.ts";
import { emptyTotals } from "./achievements.ts";
import { QUEST_GLIMMERS, QUEST_POOL, dailyQuests } from "./quests.ts";
import { ACHIEVEMENTS, TIER_GLIMMERS } from "./achievements.ts";
import {
  _pendingAbsorbForTests,
  absorbAnonGamify,
  absorbPersisted,
  gamifySnapshot,
  mergePersisted,
  normalizePersisted,
  settlePendingAbsorb,
  standingRestoreOffer,
  useGamification,
} from "./useGamification.ts";
import { PRACTICE_CHANNEL, registerRestoreChannel, useSyncStatus } from "./syncStatus.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? new Date(2026, 5, 12, 10).toISOString();
  const key = over.key ?? "builtin:minuet_g";
  const overall = over.overall ?? 70;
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

const NOW = new Date(2026, 5, 12, 12);

beforeEach(() => {
  useGamification.setState({ ...normalizePersisted(null), celebrations: [] });
  // No practice sync mounted: nothing is waiting on a restore unless a test says so.
  useSyncStatus.setState({ restored: {} });
  settlePendingAbsorb(normalizePersisted(null));
});

describe("the freeze wallet across two devices", () => {
  const T1 = "2026-09-01T09:00:00.000Z";
  const T2 = "2026-09-05T09:00:00.000Z";

  it("keeps a spend when the other copy still holds the pre-spend balance", () => {
    // Phone: three banked, then a two-day restore. iPad: last synced before it.
    const phone = normalizePersisted({
      freezes: 1, freezesSpentAt: T2, freezeMonth: "2026-09", frozenDays: ["2026-09-04", "2026-09-03"],
    });
    const ipad = normalizePersisted({ freezes: 3, freezeMonth: "2026-09" });
    for (const merged of [mergePersisted(phone, ipad), mergePersisted(ipad, phone)]) {
      expect(merged.freezes).toBe(1); // spent stays spent
      expect(merged.frozenDays).toEqual(["2026-09-04", "2026-09-03"]);
      expect(merged.freezesSpentAt).toBe(T2);
    }
    // …and a copy that then drew the month's grant on the stale balance is still
    // stale: the cap swallowed the grant on it, so it must not become the balance.
    const ipadOct = normalizePersisted({ freezes: 3, freezeMonth: "2026-10" });
    expect(mergePersisted(phone, ipadOct).freezes).toBe(2); // 1 + October's grant
  });

  it("charges restores the balance never saw", () => {
    // Both devices bought a streak back before either synced.
    const phone = normalizePersisted({
      freezes: 1, freezesSpentAt: T1, freezeMonth: "2026-09", frozenDays: ["2026-08-30", "2026-08-29"],
    });
    const ipad = normalizePersisted({
      freezes: 2, freezesSpentAt: T2, freezeMonth: "2026-09", frozenDays: ["2026-09-04"],
    });
    expect(mergePersisted(phone, ipad).freezes).toBe(0);
    expect(mergePersisted(ipad, phone).freezes).toBe(0);
  });

  it("adds back a monthly grant the spending copy never saw, never past the cap", () => {
    // Phone spent in August and has not synced since; the iPad drew September's grant.
    const phone = normalizePersisted({
      freezes: 1, freezesSpentAt: "2026-08-20T09:00:00.000Z", freezeMonth: "2026-08", frozenDays: ["2026-08-19"],
    });
    const ipad = normalizePersisted({ freezes: 3, freezeMonth: "2026-09" });
    const merged = mergePersisted(phone, ipad);
    expect(merged.freezes).toBe(2); // the phone's 1 + September's grant, once
    expect(merged.freezeMonth).toBe("2026-09");
    const full = normalizePersisted({
      freezes: 3, freezesSpentAt: T2, freezeMonth: "2026-08", frozenDays: ["2026-08-19"],
    });
    expect(mergePersisted(full, ipad).freezes).toBe(3);
  });

  it("gives a fresh device the account's balance", () => {
    const fresh = normalizePersisted(null);
    const account = normalizePersisted({
      freezes: 2, freezesSpentAt: T1, freezeMonth: "2026-09", frozenDays: ["2026-08-30"],
    });
    expect(mergePersisted(fresh, account).freezes).toBe(2);
    expect(mergePersisted(account, fresh).freezes).toBe(2);
  });

  it("merges two copies that never spent the way it always did", () => {
    const a = normalizePersisted({ freezes: 1 });
    const b = normalizePersisted({ freezes: 3 });
    expect(mergePersisted(a, b).freezes).toBe(3);
    expect(normalizePersisted({ freezes: 2 }).freezesSpentAt).toBe("");
  });

  it("stamps the wallet on a spend, not on a grant", () => {
    useGamification.getState().sync([run()], NOW);
    expect(useGamification.getState().freezesSpentAt).toBe("");
    useGamification.setState({ freezeCarry: 2 });
    const runs = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    const offer = restoreOffer(runs, new Set(), 2, NOW)!;
    useGamification.getState().restoreStreak(offer);
    expect(useGamification.getState().freezesSpentAt).not.toBe("");
  });

  it("settles to one balance whichever device asks, so the sync stops flipping", () => {
    // Both copies saw January's spend. The iPad drew February's grant; the phone
    // skipped February and drew March's. Each device merges with itself first.
    const T = "2026-01-20T09:00:00.000Z";
    const phone = normalizePersisted({ freezes: 2, freezesSpentAt: T, freezeMonth: "2026-03", frozenDays: ["2026-01-19"] });
    const ipad = normalizePersisted({ freezes: 2, freezesSpentAt: T, freezeMonth: "2026-02", frozenDays: ["2026-01-19"] });
    const onPhone = mergePersisted(phone, ipad);
    const onIpad = mergePersisted(ipad, phone);
    expect(onPhone.freezes).toBe(onIpad.freezes);
    expect(onPhone.freezes).toBe(3); // one for each month either copy drew
    // …and the result is a fixed point: merging it back with either copy moves nothing.
    expect(mergePersisted(onPhone, ipad).freezes).toBe(3);
    expect(mergePersisted(phone, onIpad).freezes).toBe(3);
    // Same stamp, same month, one copy short a grant it skipped: the fuller copy.
    const skipped = normalizePersisted({ freezes: 1, freezesSpentAt: T, freezeMonth: "2026-03", frozenDays: ["2026-01-19"] });
    expect(mergePersisted(phone, skipped).freezes).toBe(2);
    expect(mergePersisted(skipped, phone).freezes).toBe(2);
  });
});

describe("taking the anonymous bucket into the account", () => {
  // An account restored from its backup, then a signed-out afternoon on the same
  // device: 25 minutes, two quests. The bucket was written after the sign-out
  // cleared the bare keys, so none of it can already be in the account.
  const account = normalizePersisted({
    xp: 900,
    questsDone: 12,
    awarded: ["2026-06-11:warmup", "2026-06-11:scale-day"],
    totals: { ...emptyTotals(), runs: 40, greens: 300, perfects: 2, liveRuns: 30, greatRuns: 5 },
    bestStreak: 9,
    freezes: 2,
    freezeMonth: "2026-06",
    lastSync: "2026-06-11T20:00:00.000Z",
  });
  const anon = normalizePersisted({
    xp: 80,
    questsDone: 2,
    awarded: ["2026-06-12:warmup", "2026-06-12:on-target"],
    totals: { ...emptyTotals(), runs: 3, greens: 20, liveRuns: 3, greatRuns: 1 },
    bestStreak: 1,
    freezes: 1,
    freezeMonth: "2026-06",
    lastSync: "2026-06-12T15:00:00.000Z",
  });

  it("adds the XP, the cleared quests and the run counts — the claim prompt promised to keep them", () => {
    const merged = absorbPersisted(account, anon);
    expect(merged.xp).toBe(980);
    expect(merged.questsDone).toBe(14); // what the purse pays on
    expect(merged.totals.runs).toBe(43);
    expect(merged.totals.greens).toBe(320);
    expect(merged.totals.perfects).toBe(2);
    expect(merged.totals.liveRuns).toBe(33);
    expect(merged.totals.greatRuns).toBe(6);
    expect(merged.awarded).toEqual([
      "2026-06-11:scale-day",
      "2026-06-11:warmup",
      "2026-06-12:on-target",
      "2026-06-12:warmup",
    ]);
  });

  it("still treats high-water marks and the freeze wallet as a backup merge would", () => {
    const merged = absorbPersisted(account, anon);
    expect(merged.bestStreak).toBe(9);
    // The month's freeze was granted to both copies; it was not earned twice.
    expect(merged.freezes).toBe(2);
    expect(merged.lastSync).toBe("2026-06-12T15:00:00.000Z");
  });

  it("charges a rest day the bucket bought against the account's bank, not its own small one", () => {
    // Three banked in the account; the signed-out bucket spent the month's freeze
    // on a rest day. A month's grant is one grant whichever copy drew it and a
    // day protected is a day used, so the player has two left — not the bucket's
    // post-spend zero (the copy that spent last is not the picture to start
    // from here), and not three (the day was really taken).
    const restored = normalizePersisted({
      freezes: 0, freezesSpentAt: "2026-06-12T09:00:00.000Z", freezeMonth: "2026-06", frozenDays: ["2026-06-11"],
    });
    const merged = absorbPersisted(normalizePersisted({ freezes: 3, freezeMonth: "2026-06" }), restored);
    expect(merged.freezes).toBe(2);
    expect(merged.frozenDays).toEqual(["2026-06-11"]); // the rest day still counts
    // The other way round — an account that never banked, a bucket that has —
    // is the "practise first, sign up later" phone, which keeps its bank.
    expect(absorbPersisted(normalizePersisted(null), normalizePersisted({ freezes: 2 })).freezes).toBe(2);
  });

  describe("claimed before the backup landed", () => {
    // The sign-out purged the account's local copy, so the store is EMPTY when the
    // claim is answered; the backup (900 XP) is still on its way.
    const restoreThen = () => mergePersisted(useGamification.getState(), account);

    beforeEach(() => registerRestoreChannel(PRACTICE_CHANNEL));

    it("parks the bucket and adds it to the account once the pull has it", () => {
      absorbAnonGamify(JSON.stringify(anon));
      expect(useGamification.getState().xp).toBe(0); // nothing to add to yet
      expect(_pendingAbsorbForTests()?.xp).toBe(80);
      // The pull lands: the merge is "the larger wins" (900), THEN the bucket adds.
      const settled = settlePendingAbsorb(restoreThen());
      expect(settled.xp).toBe(980);
      expect(settled.questsDone).toBe(14);
      expect(settled.totals.runs).toBe(43);
      expect(settled.totals.greatRuns).toBe(6);
      // Once only.
      expect(_pendingAbsorbForTests()).toBeNull();
      expect(settlePendingAbsorb(settled).xp).toBe(980);
    });

    it("takes the bucket's bookkeeping in at once, so its runs are not paid again", () => {
      absorbAnonGamify(JSON.stringify(anon));
      const s = useGamification.getState();
      expect(s.lastSync).toBe(anon.lastSync);
      expect(s.awarded).toContain("2026-06-12:warmup");
      // History has the bucket's runs already; the engine re-syncs on them and must
      // pay no XP for them — or the afternoon would be paid now AND when the pull lands.
      const runs = [run({ date: "2026-06-11T14:00:00.000Z" }), run({ date: "2026-06-11T15:00:00.000Z" })];
      useGamification.getState().sync(runs, new Date("2026-06-12T15:30:00.000Z"));
      expect(useGamification.getState().xp).toBe(0);
      // The run counters, by contrast, are read off the list, so they show the
      // bucket's runs at once (they are on the device); the restore leaves them
      // out of the device's side of the merge and adds the bucket once
      // (usePracticeSync's restoredSnapshot tests).
      expect(useGamification.getState().totals.runs).toBe(2);
      expect(useGamification.getState().runsBase.runs).toBe(0);
    });

    it("leaves the wallet for the pull, so a rest day bought signed out is not charged to the account", () => {
      const restored = normalizePersisted({
        ...anon,
        freezes: 0,
        freezesSpentAt: "2026-06-12T09:00:00.000Z",
        frozenDays: ["2026-06-11"],
      });
      absorbAnonGamify(JSON.stringify(restored));
      // While parked the local copy carries none of the bucket's wallet: with the
      // stamp, the pull would read 0 as the balance; with the days alone, it would
      // charge them against the account's 2.
      expect(useGamification.getState().freezesSpentAt).toBe("");
      expect(useGamification.getState().frozenDays).toEqual([]);
      const settled = settlePendingAbsorb(restoreThen());
      // The account's two, less the one day the bucket took: the day is folded
      // once the account's copy is here to fold it against.
      expect(settled.freezes).toBe(1);
      expect(settled.frozenDays).toEqual(["2026-06-11"]);
    });

    it("adds at once when the backup is already on the device", () => {
      useSyncStatus.getState().markRestored(PRACTICE_CHANNEL, "tok");
      useGamification.getState().hydrate(account);
      absorbAnonGamify(JSON.stringify(anon));
      expect(useGamification.getState().xp).toBe(980);
      expect(_pendingAbsorbForTests()).toBeNull();
    });

    it("folds a second bucket parked before the first landed into it", () => {
      absorbAnonGamify(JSON.stringify(anon));
      absorbAnonGamify(JSON.stringify(normalizePersisted({ xp: 20, questsDone: 1 })));
      expect(settlePendingAbsorb(restoreThen()).xp).toBe(1000);
    });
  });

  it("is what the account-scope adapter runs, on the live store", () => {
    useGamification.getState().hydrate(account);
    absorbAnonGamify(JSON.stringify(anon));
    expect(useGamification.getState().xp).toBe(980);
    expect(useGamification.getState().questsDone).toBe(14);
    absorbAnonGamify(null);
    expect(useGamification.getState().xp).toBe(980);
  });

  it("does not sum the account backup: that is a picture of the same total", () => {
    expect(mergePersisted(account, anon).xp).toBe(900);
  });
});

describe("useGamification.sync", () => {
  it("pays run XP + the warm-up quest once, and unlocks first-note", () => {
    const runs = [run()];
    useGamification.getState().sync(runs, NOW);
    const s = useGamification.getState();
    // 10 (run, score 70) + 20 (warm-up quest) — rotating quests may add more,
    // so assert the floor and the recorded award.
    expect(s.xp).toBeGreaterThanOrEqual(30);
    expect(s.awarded).toContain("2026-06-12:warmup");
    expect(s.unlocked["first-note"]).toBeTruthy();
    expect(s.totals.runs).toBe(1);
    expect(s.celebrations.length).toBeGreaterThanOrEqual(2); // quest + badge

    // Re-syncing the same runs changes nothing.
    const xp = s.xp;
    useGamification.getState().sync(runs, NOW);
    expect(useGamification.getState().xp).toBe(xp);
    expect(useGamification.getState().totals.runs).toBe(1);
  });

  it("counts only runs newer than lastSync", () => {
    const first = run({ date: new Date(2026, 5, 12, 9).toISOString() });
    useGamification.getState().sync([first], NOW);
    const xpAfterFirst = useGamification.getState().xp;
    const awardedAfterFirst = useGamification.getState().awarded;

    const second = run({ date: new Date(2026, 5, 12, 11).toISOString(), overall: 95 });
    useGamification.getState().sync([second, first], NOW);
    const s = useGamification.getState();
    expect(s.totals.runs).toBe(2); // first not recounted
    // XP delta = the new run's 20 (95 → 10 + 10 bonus) plus whatever quests the
    // second run newly completed (the day's rotating picks vary by date).
    const questXp = s.awarded
      .filter((k) => !awardedAfterFirst.includes(k))
      .map((k) => QUEST_POOL.find((q) => q.id === k.split(":")[1])!.xp)
      .reduce((a, b) => a + b, 0);
    expect(s.xp).toBe(xpAfterFirst + 20 + questXp);
  });

  it("keeps XP and badges when history is cleared; the run counters follow the list", () => {
    useGamification.getState().sync([run()], NOW);
    const before = useGamification.getState();
    useGamification.getState().sync([], NOW); // the only run deleted
    const after = useGamification.getState();
    expect(after.xp).toBe(before.xp);
    expect(after.unlocked["first-note"]).toBeTruthy();
    // The counters are read off the list in front of the checkpoint, so a
    // deleted run leaves them — it is not banked, or a copy that still held it
    // would bring it back to be counted a second time (gamifyLedger tests).
    expect(after.totals.runs).toBe(0);
    expect(after.runsBase.runs).toBe(0);
  });

  it("tracks the best-streak high-water mark and cheers an extension", () => {
    const days = [10, 11, 12].map((d) => run({ date: new Date(2026, 5, d, 9).toISOString() }));
    // Sync the first two days as already-known history…
    useGamification.getState().sync(days.slice(0, 2), new Date(2026, 5, 11, 12));
    useGamification.setState({ celebrations: [] });
    // …then today's run arrives.
    useGamification.getState().sync(days, NOW);
    const s = useGamification.getState();
    expect(s.bestStreak).toBe(3);
    expect(s.unlocked["streak-3"]).toBeTruthy();
    expect(s.celebrations.some((c) => c.kind === "streak" && c.title === "3-day streak!")).toBe(true);
    // A second run the same day must not cheer the streak again.
    useGamification.setState({ celebrations: [] });
    useGamification.getState().sync([run({ date: new Date(2026, 5, 12, 13).toISOString() }), ...days], NOW);
    expect(useGamification.getState().celebrations.some((c) => c.kind === "streak")).toBe(false);
  });

  it("dismissCelebration pops the queue head", () => {
    useGamification.getState().sync([run()], NOW);
    const n = useGamification.getState().celebrations.length;
    useGamification.getState().dismissCelebration();
    expect(useGamification.getState().celebrations).toHaveLength(n - 1);
  });

  it("grants the monthly freeze but never spends it on its own", () => {
    // A 2-day streak (9th + 10th), the 11th missed, syncing on the 12th — the
    // exact shape a freeze can save. sync() must still leave the bank alone:
    // spending is the player's call, via StreakRestorePrompt.
    const days = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    useGamification.getState().sync(days, NOW);
    const s = useGamification.getState();
    expect(s.freezes).toBe(1); // granted…
    expect(s.frozenDays).toHaveLength(0); // …and untouched
    expect(s.freezeMonth).toBe("2026-06");
    expect(s.celebrations.some((c) => c.title === "Streak saved!")).toBe(false);
  });

  it("grants at most one freeze a month, capped at three", () => {
    useGamification.getState().sync([run()], NOW);
    expect(useGamification.getState().freezes).toBe(1);
    useGamification.getState().sync([run()], NOW); // same month, no second grant
    expect(useGamification.getState().freezes).toBe(1);

    for (const m of [6, 7, 8, 9]) {
      useGamification.getState().sync([run()], new Date(2026, m, 3, 12));
    }
    expect(useGamification.getState().freezes).toBe(3); // MAX_FREEZES
  });

  it("restoreStreak spends one freeze per day and banks the streak", () => {
    // 2-day streak (9th + 10th), the 11th missed — a 1-freeze restore.
    const runs = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    useGamification.setState({ freezeCarry: 2, freezes: 2 });
    const offer = restoreOffer(runs, new Set(), 2, NOW)!;
    expect(offer.days).toEqual(["2026-06-11"]);

    useGamification.getState().restoreStreak(offer);
    const s = useGamification.getState();
    expect(s.freezes).toBe(1); // one day, one freeze
    expect(s.frozenDays).toContain("2026-06-11");
    expect(s.bestStreak).toBe(2);
    expect(s.celebrations.some((c) => c.title === "Streak restored!")).toBe(true);
  });

  it("restoreStreak refuses an offer the bank can't cover", () => {
    useGamification.setState({ freezeCarry: 1, freezes: 1 });
    useGamification.getState().restoreStreak({
      days: ["2026-06-11", "2026-06-10"],
      streak: 4,
      broke: 4,
      anchor: "2026-06-09",
    });
    const s = useGamification.getState();
    expect(s.freezes).toBe(1); // untouched
    expect(s.frozenDays).toHaveLength(0);
  });

  it("puts no streak up for sale until the account's backup has landed", () => {
    // A sign-out purged the account's local copy, and the claimed bucket's two runs
    // read as a streak that broke on the 11th. The engine's first sync grants the
    // month's freeze to the empty copy — exactly enough to buy the day back.
    const runs = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    useGamification.getState().sync(runs, NOW);
    const local = useGamification.getState();
    expect(local.freezes).toBe(1);
    expect(restoreOffer(runs, new Set(), local.freezes, NOW)).not.toBeNull();
    expect(standingRestoreOffer(runs, local.frozenDays, local.freezes, local.declinedRestore, false, NOW)).toBeNull();
    // Once the pull has landed the same picture is for sale, from the account's wallet.
    const offer = standingRestoreOffer(runs, local.frozenDays, local.freezes, local.declinedRestore, true, NOW);
    expect(offer?.days).toEqual(["2026-06-11"]);

    // Why the wait: the offer is measured on a fragment — the bucket's two runs
    // stand in for the account's whole history — and paid from a wallet that is
    // not yet the account's. The spend itself is safe to merge either way round:
    // the fold reads it as one day off the account's bank, whichever device asks.
    useGamification.getState().restoreStreak(offer!);
    const spent = gamifySnapshot(useGamification.getState());
    const account = normalizePersisted({
      freezes: 2,
      freezesSpentAt: "2026-05-03T09:00:00.000Z",
      freezeMonth: "2026-06",
      frozenDays: ["2026-04-30"],
    });
    expect(mergePersisted(spent, account).freezes).toBe(1);
    expect(mergePersisted(account, spent).freezes).toBe(1);
  });

  it("declineRestore silences the offer for the streak that ended, as the gap widens", () => {
    const runs = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    const offer = restoreOffer(runs, new Set(), 3, NOW)!;
    useGamification.getState().declineRestore(offer.anchor);
    expect(useGamification.getState().declinedRestore).toBe("2026-06-10");

    // A day later the gap is wider, but it's the same broken streak — the same
    // anchor — so the refusal still covers it and we don't re-ask.
    const later = restoreOffer(runs, new Set(), 3, new Date(2026, 5, 13, 12))!;
    expect(later.days).toHaveLength(2);
    expect(later.anchor).toBe(useGamification.getState().declinedRestore);
  });


  it("cheers a level-up when XP crosses a level boundary", () => {
    useGamification.setState({ xp: 95, lastSync: "2026-06-01T00:00:00.000Z" });
    useGamification.getState().sync([run({ overall: 95 })], NOW); // pays ≥20 XP → past 100
    const s = useGamification.getState();
    expect(s.xp).toBeGreaterThanOrEqual(100);
    expect(s.celebrations.some((c) => c.kind === "level")).toBe(true);
  });
});

describe("what the loop pays into the purse", () => {
  it("counts each quest cleared exactly once", () => {
    const runs = [run()];
    useGamification.getState().sync(runs, NOW);
    const first = useGamification.getState().questsDone;
    expect(first).toBeGreaterThanOrEqual(1); // the warm-up at least

    // Re-syncing the same runs must not pay for them again.
    useGamification.getState().sync(runs, NOW);
    expect(useGamification.getState().questsDone).toBe(first);
  });

  it("never counts more than the day actually offers", () => {
    const runs = [run(), run({ overall: 92, date: new Date(2026, 5, 12, 11).toISOString() })];
    useGamification.getState().sync(runs, NOW);
    const day = dailyQuests("2026-06-12").length;
    expect(useGamification.getState().questsDone).toBeLessThanOrEqual(day);
  });

  it("tracks the awarded keys it was counted from", () => {
    useGamification.getState().sync([run()], NOW);
    const s = useGamification.getState();
    expect(s.questsDone).toBe(s.awarded.length);
  });

  it("takes the larger count when two devices merge", () => {
    const a = normalizePersisted({ questsDone: 12 });
    const b = normalizePersisted({ questsDone: 30 });
    expect(mergePersisted(a, b).questsDone).toBe(30);
    expect(mergePersisted(b, a).questsDone).toBe(30);
  });

  it("reads a snapshot saved before the counter existed as zero, not undefined", () => {
    expect(normalizePersisted({ xp: 400 }).questsDone).toBe(0);
    expect(normalizePersisted(null).questsDone).toBe(0);
  });

  it("holds the rate card: a day of quests is 75, a cabinet is 5/25/100", () => {
    expect(dailyQuests("2026-06-12").length * QUEST_GLIMMERS).toBe(75);
    expect(TIER_GLIMMERS).toEqual({ bronze: 5, silver: 25, gold: 100 });
    // the whole cabinet, once, over a career: about eleven draws at 150 each
    expect(ACHIEVEMENTS.reduce((n, a) => n + TIER_GLIMMERS[a.tier], 0)).toBe(1625);
  });
});
