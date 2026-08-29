/**
 * The purse, as every screen that shows it reads it.
 *
 * Glimmers are the app's ONE currency. Accessories are no longer sold, so the
 * only thing practice buys is a draw from the Hatchery — and because a draw
 * always hands over exactly one part you did not own, what has been spent is a
 * pure function of the collection: PULL_COST * won.length. Nothing is banked.
 *
 * That identity is the whole design. A running total would have to be merged
 * between devices and could double-count; a list of parts unions, is idempotent
 * under re-merge, and cannot be spent twice.
 *
 * `unlocked` is still subtracted, and still matters: it is what a player bought
 * back when the shop existed. Those glimmers stay spent — refunding them
 * retroactively would hand a veteran a fistful of free draws for having shopped
 * before the rules changed.
 *
 * Lives outside glimmers.ts on purpose: that module is pure arithmetic and is
 * unit-tested under plain node, so it must not pull in the browser-backed
 * stores this hook subscribes to.
 */
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { useGacha } from "./gacha.ts";
import { balanceOf, forcedBalance, useGlimmers } from "./glimmers.ts";

/**
 * The purse right now, read imperatively.
 *
 * A draw must bill against THIS, not against a balance captured in a render
 * closure: a sync hydrate or a fast double-tap between render and click would
 * otherwise overdraw, invisibly, because the balance is clamped at zero.
 */
export function currentGlimmers(): number {
  const totals = useStudioSession.getState().totals;
  const unlocked = useGlimmers.getState().unlocked;
  const won = useGacha.getState().won;
  const preview = usePreviewStats.getState();
  return preview.walletOn
    ? forcedBalance(preview.glimmers, unlocked, won)
    : balanceOf(totals, unlocked, won);
}

export function useGlimmerBalance(): number {
  const totals = useStudioSession((s) => s.totals);
  const unlocked = useGlimmers((s) => s.unlocked);
  const won = useGacha((s) => s.won);
  // ONE switch, and it is the purse's own: faking the record leaves the ledger
  // alone, so the Hatchery can be tried on a real player's account with only
  // the money dialled up (Settings → Testing → Force glimmers). It stands in
  // for what practice EARNED, so draws still come off it and it can never mint
  // a pull that was not paid for.
  const forced = usePreviewStats((s) => s.walletOn);
  const dialled = usePreviewStats((s) => s.glimmers);
  return forced ? forcedBalance(dialled, unlocked, won) : balanceOf(totals, unlocked, won);
}
