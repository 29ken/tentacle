/**
 * The glimmer balance, as every screen that shows it reads it.
 *
 * Derived, never banked (see glimmers.ts): what practice has earned, less what
 * has been spent. Kept in one hook so the purse in the home corner and the one
 * in the shop header can never disagree — including under the testing
 * override, which stands in for what practice EARNED while spending still
 * comes off it.
 *
 * Lives outside glimmers.ts on purpose: that module is pure arithmetic and is
 * unit-tested under plain node, so it must not pull in the browser-backed
 * stores this hook subscribes to.
 */
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { useGacha } from "./gacha.ts";
import { balanceOf, forcedBalance, useGlimmers } from "./glimmers.ts";

export function useGlimmerBalance(): number {
  const totals = useStudioSession((s) => s.totals);
  const unlocked = useGlimmers((s) => s.unlocked);
  // ONE switch, and it is the purse's own: faking the record leaves the wallet
  // alone, so the shop can be tried out on a real player's account with only
  // the money dialled up (Settings → Testing → Force glimmers)
  const forced = usePreviewStats((s) => s.walletOn);
  const dialled = usePreviewStats((s) => s.glimmers);
  // The Hatchery's correction. A won part lands in the SAME `unlocked` set as a
  // bought one — that is what keeps every ownership check in the app working
  // untouched — but the wallet reads "spent" off the prices of what you own, so
  // winning a crown would quietly bill you ninety glimmers for it. `credit`
  // holds the face value of everything won (plus duplicate payouts) and cancels
  // that exactly; `spent` is what the draws themselves cost. Net: a pull moves
  // the purse by the pull price, never by the prize's.
  const credit = useGacha((s) => s.credit);
  const drawn = useGacha((s) => s.spent);
  const base = forced ? forcedBalance(dialled, unlocked) : balanceOf(totals, unlocked);
  return Math.max(0, base + credit - drawn);
}
