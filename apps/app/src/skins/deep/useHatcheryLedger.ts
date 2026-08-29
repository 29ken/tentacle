/**
 * The two writes that keep the derived purse honest. Mounted once, by the
 * Deep's home screen.
 *
 * It lives here rather than inside useStudioSession.accrue because that is core
 * state and this is skin logic: reaching from the studio clock into the
 * Hatchery would invert the layering and risk an import cycle (gacha → glimmers
 * → studioTime). Subscribing is the same effect with none of that.
 *
 * WHY THESE HAVE TO BE WRITTEN AT ALL, in a design that prides itself on
 * deriving everything:
 *
 *   · `worn` — the refine bonus is worth +1 glimmer on a qualifying day, but
 *     the purse re-prices EVERY remembered day on every render. If the bonus
 *     depended on what is worn right now, changing hats would rewrite history:
 *     equip a refined crown and every past day repays at the new rate; take it
 *     off and the purse tries to claw back glimmers already spent, where the
 *     clamp turns the deficit silently into "you have 0". So each day records
 *     the rate it was earned at. Past days keep it; today's change moves today
 *     and nothing else.
 *   · `opened` — the daily reward is for opening the app, which no practice
 *     record can tell us, so the day is written when the home screen mounts.
 *   · `earnedHigh` — the earn side is a ROLLING WINDOW (buckets prune at 800
 *     days, the account mirror carries 60) while the draw log is PERMANENT.
 *     Without a floor, a fresh install restores two months of earnings against
 *     a lifetime of draws and derives a purse of exactly zero, for ever.
 *
 * Both are monotone: only ever raised, never lowered, so neither can double-pay
 * and both merge by max.
 */
import { useEffect } from "react";
import { dayKey } from "../../state/studioTime.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { useGacha } from "./gacha.ts";
import { earnedGlimmers, useGlimmers } from "./glimmers.ts";
import { refinePoints } from "./refine.ts";
import { useInkyLook } from "./useInkyLook.ts";
import { earnCtx } from "./useGlimmerBalance.ts";

export function useHatcheryLedger(): void {
  const totals = useStudioSession((s) => s.totals);
  const face = useInkyLook((s) => s.face);
  const colorway = useInkyLook((s) => s.colorway);
  const draws = useGacha((s) => s.draws);
  const worn = useGacha((s) => s.worn);
  const unlocked = useGlimmers((s) => s.unlocked);
  // the testing dial stands in for earnings; it is not a record, and must never
  // become a permanent floor on a real account
  const forced = usePreviewStats((s) => s.walletOn);

  useEffect(() => {
    const today = dayKey();
    // turning up is the daily reward: the home screen mounting IS the open
    useGacha.getState().markOpened(today);
    const ms = totals.daily?.[today] ?? 0;
    // only a day that has actually been practised records a rate
    if (ms > 0) {
      const p = refinePoints({ face, colorway, updatedAt: null }, draws, unlocked);
      if (p > 0) useGacha.getState().markWorn(today, p);
    }
    if (!forced) {
      useGacha.getState().bumpEarned(earnedGlimmers(totals, earnCtx(totals, draws, worn)));
    }
  }, [totals, face, colorway, draws, worn, unlocked, forced]);
}
