/**
 * Growth is announced, and the announcement has to be honest.
 *
 * The rule this file defends: he is drawn at the notch he has been SHOWN, and
 * the difference between that and what his hours have earned is the cue over
 * his head. Two ways to get that wrong, both worse than the silent creep it
 * replaced — greeting an existing player with a backlog of growths they already
 * lived through, and un-growing someone because a second device had an older
 * idea of how big he was.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { HeroStats } from "../milestones.ts";
import { emptyLedger, useDeepState } from "./deepState.ts";
import { GROWTH, growthNotch } from "./inkyStages.ts";
import { emptyDeepBackup, mergeDeepBackups, normalizeDeepBackup } from "./deepBackup.ts";
import { useSyncStatus } from "../../state/syncStatus.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";

function stats(over: Partial<HeroStats> = {}): HeroStats {
  return { streak: 0, bestStreak: 0, lifetimeMin: 0, todayMin: 0, weekMin: 0, runCount: 0, level: 1, ...over };
}

beforeEach(() => {
  useDeepState.setState(emptyLedger());
  useSyncStatus.setState({ restored: {} });
  useCommunityAuth.setState({ token: null });
});

describe("the growth ledger", () => {
  it("adoption marks everything already earned as already seen", () => {
    // A 100-hour player meeting The Deep for the first time is not owed seven
    // growths — same rule the ceremony backfill has always followed.
    useCommunityAuth.setState({ token: "tok" });
    const veteran = stats({ lifetimeMin: 100 * 60, runCount: 40, bestStreak: 9 });
    useDeepState.getState().ensureAdopted(veteran);
    expect(useDeepState.getState().grownTo).toBe(growthNotch(veteran));
  });

  it("baselines a ledger that never recorded a notch, and only that one", () => {
    const s = () => useDeepState.getState();
    expect(s().grownTo).toBeNull();
    const at20 = stats({ lifetimeMin: 20 * 60, runCount: 5 });
    s().baselineGrowth(at20);
    expect(s().grownTo).toBe(growthNotch(at20));
    // a second call is a no-op even as the hours keep climbing — otherwise the
    // baseline would keep swallowing growths instead of the player seeing them
    s().baselineGrowth(stats({ lifetimeMin: 300 * 60, runCount: 50 }));
    expect(s().grownTo).toBe(growthNotch(at20));
  });

  it("never un-grows him", () => {
    const s = () => useDeepState.getState();
    s().witnessGrowth(5);
    s().witnessGrowth(2);
    expect(s().grownTo).toBe(5);
    s().witnessGrowth(6);
    expect(s().grownTo).toBe(6);
  });

  it("a ledger written before growth was a beat reads as unknown, not zero", () => {
    // -1 or 0 here would tell a 200-hour player he is an Inklet who owes eight
    // pokes; null means "ask the hours" and is baselined on the next render.
    const legacy = normalizeDeepBackup({
      ledger: { adopted: "2026-01-01T00:00:00.000Z", collected: [], hatchSeen: true },
    });
    expect(legacy.ledger.grownTo).toBeNull();
  });

  it("a growth seen on one device is not owed again on the other", () => {
    const a = emptyDeepBackup();
    const b = emptyDeepBackup();
    a.ledger.grownTo = 6;
    b.ledger.grownTo = 3;
    expect(mergeDeepBackups(a, b).ledger.grownTo).toBe(6);
    expect(mergeDeepBackups(b, a).ledger.grownTo).toBe(6);
    // …and a device that has never recorded one simply has nothing to say
    b.ledger.grownTo = null;
    expect(mergeDeepBackups(a, b).ledger.grownTo).toBe(6);
    a.ledger.grownTo = null;
    expect(mergeDeepBackups(a, b).ledger.grownTo).toBeNull();
  });
});

describe("what the cue is worth", () => {
  it("a notch is owed the moment the hours cross it, and only then", () => {
    // the gate's whole input: earned vs shown
    const justUnder = stats({ lifetimeMin: (GROWTH[3].hours - 0.1) * 60, runCount: 5 });
    const justOver = stats({ lifetimeMin: GROWTH[3].hours * 60, runCount: 5 });
    expect(growthNotch(justUnder)).toBe(2);
    expect(growthNotch(justOver)).toBe(3);
  });

  it("the hatch is not a growth — an egg can never wear the cue", () => {
    expect(growthNotch(stats())).toBe(-1);
  });
});
