/**
 * Adoption is a once-ever, irreversible reading of "how far along is this
 * player" — so it must not run against a half-restored device.
 *
 * The bug: a second phone signed into the same account had an empty ledger AND
 * zero practice time (the studio mirror was write-only), so adoption stamped a
 * veteran as a newcomer — hatchSeen false — and Inky hatched all over again.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { HeroStats } from "../milestones.ts";
import { useDeepState } from "./deepState.ts";
import { registerRestoreChannel, useSyncStatus } from "../../state/syncStatus.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";

function stats(over: Partial<HeroStats> = {}): HeroStats {
  return { streak: 0, bestStreak: 0, lifetimeMin: 0, todayMin: 0, weekMin: 0, runCount: 0, level: 1, ...over };
}

/** Put the ledger back to "never adopted" between cases. */
function resetLedger(): void {
  useDeepState.setState({
    adopted: null,
    collected: [],
    hatchSeen: false,
    encounterSeen: false,
    eggArrived: false,
  });
}

beforeEach(() => {
  resetLedger();
  useSyncStatus.setState({ restored: {} });
  useCommunityAuth.setState({ token: null });
});

describe("ensureAdopted waits for the account", () => {
  it("refuses to adopt at all while signed out — no account, no creature", () => {
    useDeepState.getState().ensureAdopted(stats({ lifetimeMin: 120, runCount: 9 }));
    expect(useDeepState.getState().adopted).toBeNull();
  });

  it("refuses to stamp while a signed-in device is still restoring", () => {
    registerRestoreChannel("practice");
    useCommunityAuth.setState({ token: "tok" });
    // Runs have landed but practice time hasn't — exactly the half-restored
    // state that used to misread a veteran as brand new.
    useDeepState.getState().ensureAdopted(stats({ runCount: 1 }));
    expect(useDeepState.getState().adopted).toBeNull();
  });

  it("stamps a veteran as having met Inky once the restore lands", () => {
    registerRestoreChannel("practice");
    useCommunityAuth.setState({ token: "tok" });
    useDeepState.getState().ensureAdopted(stats({ runCount: 1 }));
    expect(useDeepState.getState().adopted).toBeNull();

    useSyncStatus.getState().markRestored("practice", "tok");
    useDeepState.getState().ensureAdopted(stats({ lifetimeMin: 400, runCount: 30, bestStreak: 12 }));
    const s = useDeepState.getState();
    expect(s.adopted).not.toBeNull();
    expect(s.hatchSeen).toBe(true); // no second hatching
    expect(s.collected).toContain("h5"); // history is backfilled, not queued
  });

  it("waits for EVERY registered channel, not just the first to finish", () => {
    registerRestoreChannel("practice");
    registerRestoreChannel("studio-minutes");
    useCommunityAuth.setState({ token: "tok" });
    useSyncStatus.getState().markRestored("practice", "tok");
    // Practice time is the channel that decides Inky's stage — adopting before
    // it lands is the whole bug, so one channel finishing is not enough.
    useDeepState.getState().ensureAdopted(stats({ runCount: 30 }));
    expect(useDeepState.getState().adopted).toBeNull();

    useSyncStatus.getState().markRestored("studio-minutes", "tok");
    useDeepState.getState().ensureAdopted(stats({ lifetimeMin: 400, runCount: 30 }));
    expect(useDeepState.getState().adopted).not.toBeNull();
  });

  it("is still idempotent — a second call never re-stamps", () => {
    useCommunityAuth.setState({ token: "tok" });
    useDeepState.getState().ensureAdopted(stats({ lifetimeMin: 120 }));
    const first = useDeepState.getState().adopted;
    expect(first).not.toBeNull();
    useDeepState.getState().ensureAdopted(stats({ lifetimeMin: 900 }));
    expect(useDeepState.getState().adopted).toBe(first);
  });
});

/** The egg is handed over on the home screen, once per player — so adoption
 *  decides then and there whether one is owed at all. */
describe("the egg's arrival", () => {
  it("is owed to a brand-new account", () => {
    useCommunityAuth.setState({ token: "tok" });
    useDeepState.getState().ensureAdopted(stats());
    expect(useDeepState.getState().eggArrived).toBe(false);
  });

  it("is not owed to anyone already past the egg", () => {
    useCommunityAuth.setState({ token: "tok" });
    // one recorded minute is a hatched Inky — there is no egg to arrive
    useDeepState.getState().ensureAdopted(stats({ lifetimeMin: 12, runCount: 1 }));
    expect(useDeepState.getState().eggArrived).toBe(true);
  });

  it("is spent for good once it has played", () => {
    useCommunityAuth.setState({ token: "tok" });
    useDeepState.getState().ensureAdopted(stats());
    useDeepState.getState().markEggArrived();
    expect(useDeepState.getState().eggArrived).toBe(true);
    // and nothing later un-spends it
    useDeepState.getState().ensureAdopted(stats());
    expect(useDeepState.getState().eggArrived).toBe(true);
  });
});
