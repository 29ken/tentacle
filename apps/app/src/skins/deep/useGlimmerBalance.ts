/**
 * The purse, as every screen that shows it reads it.
 *
 * Glimmers are the app's ONE currency, and every part of the loop pays into it:
 * the day's minutes, the run of days, the day's quests and the medal cabinet
 * (see glimmers.ts). Accessories are no longer sold, so the only thing it buys
 * is a draw from the Hatchery, and what has been spent is a fold over the draw
 * log. Nothing is banked on the spending side.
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
import { useGamification } from "../../state/useGamification.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { chargesOf, potionGlimmers, spentOnDraws, useGacha } from "./gacha.ts";
import { rebateGlimmers } from "./refine.ts";
import { SHORT_MIN } from "./boosts.ts";
import {
  DAILY_AT_MIN,
  balanceOf,
  forcedBalance,
  useGlimmers,
  type EarnCtx,
  type LoopEarnings,
} from "./glimmers.ts";
import { dayMinutes, type StudioTotals } from "../../state/studioTime.ts";

/**
 * The purse right now, read imperatively.
 *
 * A draw must bill against THIS, not against a balance captured in a render
 * closure: a sync hydrate or a fast double-tap between render and click would
 * otherwise overdraw, invisibly, because the balance is clamped at zero.
 */
/**
 * Which days a short charge rescued.
 *
 * Charges are counted in PRACTICE DAYS, never wall-clock, so a potion waits for
 * ever rather than expiring while a child is ill or at school. The eligible
 * days are exactly those in [SHORT_MIN, DAILY_AT_MIN) — days that would
 * otherwise pay nothing — taken oldest first so the answer is a pure function
 * of the record and every device folds the same set.
 */
export function shortDays(totals: StudioTotals, charges: number): Set<string> {
  const out = new Set<string>();
  if (charges <= 0) return out;
  const days = Object.keys(totals.daily ?? {}).sort();
  for (const day of days) {
    if (out.size >= charges) break;
    const m = dayMinutes(totals.daily[day] ?? 0);
    if (m >= SHORT_MIN && m < DAILY_AT_MIN) out.add(day);
  }
  return out;
}

export function earnCtx(totals: StudioTotals, draws: ReturnType<typeof useGacha.getState>["draws"], worn: Record<string, number>): EarnCtx {
  return { short: shortDays(totals, chargesOf(draws, "short")), worn };
}

/**
 * The earn context, as a screen reads it.
 *
 * Exists so a screen cannot quietly disagree with the purse: a short charge
 * rescues a [10,15) minute day and refine points top a day up, and any caller
 * that reaches for earnedOnDay without this shows a day as unearned that the
 * balance has already paid for.
 */
export function useEarnCtx(): EarnCtx {
  const totals = useStudioSession((s) => s.totals);
  const draws = useGacha((s) => s.draws);
  const worn = useGacha((s) => s.worn);
  return earnCtx(totals, draws, worn);
}

/** What the day's quests and the medal cabinet have paid. */
export function loopEarnings(): LoopEarnings {
  const g = useGamification.getState();
  const x = useGacha.getState();
  const unlocked = useGlimmers.getState().unlocked;
  return {
    questsDone: g.questsDone,
    badges: Object.keys(g.unlocked),
    opened: x.opened,
    potions: potionGlimmers(x.draws) + rebateGlimmers(x.draws, unlocked),
  };
}

export function currentGlimmers(): number {
  const totals = useStudioSession.getState().totals;
  const unlocked = useGlimmers.getState().unlocked;
  const g = useGacha.getState();
  const preview = usePreviewStats.getState();
  const spent = spentOnDraws(g.draws);
  return preview.walletOn
    ? forcedBalance(preview.glimmers)
    : balanceOf(
        totals,
        unlocked,
        spent,
        earnCtx(totals, g.draws, g.worn),
        g.earnedHigh,
        loopEarnings(),
      );
}

export function useGlimmerBalance(): number {
  const totals = useStudioSession((s) => s.totals);
  const unlocked = useGlimmers((s) => s.unlocked);
  const draws = useGacha((s) => s.draws);
  const worn = useGacha((s) => s.worn);
  const high = useGacha((s) => s.earnedHigh);
  const opened = useGacha((s) => s.opened);
  const questsDone = useGamification((s) => s.questsDone);
  // The badge set, subscribed to by identity: sync() only ever replaces this
  // object when a badge actually unlocks, so the fold below re-runs then and
  // not on every XP tick.
  const badges = useGamification((s) => s.unlocked);
  // ONE switch, and it is the purse's own: faking the record leaves the ledger
  // alone, so the Hatchery can be tried on a real player's account with only
  // the money dialled up. It stands in for what practice EARNED, so draws still
  // come off it and it can never mint a pull that was not paid for — and it is
  // deliberately never written into earnedHigh, which is a record, not a dial.
  const forced = usePreviewStats((s) => s.walletOn);
  const dialled = usePreviewStats((s) => s.glimmers);
  const spent = spentOnDraws(draws);
  return forced
    ? forcedBalance(dialled)
    : balanceOf(totals, unlocked, spent, earnCtx(totals, draws, worn), high, {
        questsDone,
        badges: Object.keys(badges),
        opened,
        potions: potionGlimmers(draws) + rebateGlimmers(draws, unlocked),
      });
}
