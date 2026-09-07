/**
 * Today's reward, on the home screen — the two things a day is worth and where
 * each stands.
 *
 * Fifteen for turning up, paid the moment this screen mounts; then a glimmer a
 * minute at the instrument, to ninety. A hundred and five at most, before the
 * day's quests. The strip is a READOUT, not
 * a button: there is nothing to claim, and a player who practises and never
 * looks at this is paid exactly the same.
 *
 * It sits directly above the Hatchery bar because the two are one sentence:
 * this is where the glimmers come from, that is what they are for.
 */
import { useStudioSession } from "../../state/useStudioSession.ts";
import { dayKey } from "../../state/studioTime.ts";
import { DAILY_AT_MIN, DAY_CAP, OPEN_REWARD, WELCOME, earnedOnDay } from "./glimmers.ts";
import { useGacha } from "./gacha.ts";
import { useEarnCtx } from "./useGlimmerBalance.ts";

export function DailyLadder() {
  const daily = useStudioSession((s) => s.totals.daily);
  const opened = useGacha((s) => s.opened);
  const today = dayKey();

  // Through the same context the purse reads. Without it the strip contradicts
  // the money on exactly the days the potions are for: a short charge rescues a
  // [10,15) minute day and refine points top a day up, and both are invisible
  // here while the balance has already paid them.
  const ctx = useEarnCtx();

  const first = opened.length <= 1 && opened[0] === today;
  const open = first ? WELCOME : OPEN_REWARD;
  const played = earnedOnDay(daily?.[today] ?? 0, today, ctx);
  const done = played >= DAY_CAP;

  const sub = done
    ? "Today's full."
    : played > 0
      ? `Up to ${DAY_CAP - played} more for playing.`
      : `${DAILY_AT_MIN} minutes starts today's practice reward.`;

  return (
    <div className="sk-ladder">
      <div className="sk-ladder-head">
        <span className="sk-ladder-title">
          Today <i aria-hidden="true">✦</i>
          {open + played}
        </span>
        <span className="sk-ladder-sub">{sub}</span>
      </div>
    </div>
  );
}
