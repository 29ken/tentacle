/**
 * The glimmer balance, as every screen that shows it reads it.
 *
 * Derived, never banked (see glimmers.ts): what practice has earned, less what
 * has been spent. Kept in one hook so the purse in the home corner and the one
 * in the shop header can never disagree — including under the testing override,
 * which stands in for what practice EARNED while spending still comes off it.
 *
 * The Hatchery does NOT appear here, and that is the point. A drawn part goes
 * into the gacha's own `won` list rather than the wallet's `unlocked`, so
 * `spentGlimmers(unlocked)` stays exactly "what you bought" — glimmers.ts's own
 * invariant. An earlier build filed won parts with the purchases and then
 * carried a `credit` term here to cancel the price that implied; that
 * correction was not in the account backup, so a restore quietly billed a
 * player the full shop price of everything they had ever won. There is no
 * correction to lose now because there is no correction.
 *
 * Lives outside glimmers.ts on purpose: that module is pure arithmetic and is
 * unit-tested under plain node, so it must not pull in the browser-backed
 * stores this hook subscribes to.
 */
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { balanceOf, forcedBalance, useGlimmers } from "./glimmers.ts";

export function useGlimmerBalance(): number {
  const totals = useStudioSession((s) => s.totals);
  const unlocked = useGlimmers((s) => s.unlocked);
  // ONE switch, and it is the purse's own: faking the record leaves the wallet
  // alone, so the shop can be tried out on a real player's account with only
  // the money dialled up (Settings → Testing → Force glimmers)
  const forced = usePreviewStats((s) => s.walletOn);
  const dialled = usePreviewStats((s) => s.glimmers);
  return forced ? forcedBalance(dialled, unlocked) : balanceOf(totals, unlocked);
}
