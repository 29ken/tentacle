/**
 * The daily reward ladder, on the home screen — where the run stands and what
 * the next day of it is worth.
 *
 * Seven rungs, then it starts again (skins/deep/glimmers.ts). The strip is a
 * READOUT, not a button: the ladder is derived from the studio's own daily
 * record, so there is nothing to claim here and nothing that can be missed by
 * not tapping. A player who practises and never opens this screen is paid
 * exactly the same.
 *
 * It sits directly above the Hatchery bar because the two are one sentence:
 * this is where the glimmers come from, that is what they are for.
 */
import { useStudioSession } from "../../state/useStudioSession.ts";
import { dayKey } from "../../state/studioTime.ts";
import { DAILY_AT_MIN, STREAK_LADDER, dailyReward, streakBonus } from "./glimmers.ts";

export function DailyLadder() {
  const daily = useStudioSession((s) => s.totals.daily);
  const today = dayKey();

  const { nth, rung, done, bonus: todayPays } = dailyReward(daily, today);
  const tomorrowPays = streakBonus(nth + 1);

  const sub = done
    ? rung === STREAK_LADDER.length
      ? "The week's best. The ladder starts again tomorrow."
      : `Practise tomorrow for +${tomorrowPays}.`
    : todayPays > 0
      ? `${DAILY_AT_MIN} minutes today keeps the run — and pays +${todayPays}.`
      : `${DAILY_AT_MIN} minutes today starts the run.`;

  return (
    <div className="sk-ladder">
      <div className="sk-ladder-head">
        <span className="sk-ladder-title">Day {nth}</span>
        <span className="sk-ladder-sub">{sub}</span>
      </div>
      {/* One live region for the whole strip: the pips are a picture of the
          sentence above, and reading fourteen of them aloud would bury it. */}
      <div
        className="sk-ladder-track"
        role="img"
        aria-label={`Day ${rung} of seven in this run. ${sub}`}
      >
        {STREAK_LADDER.map((amount, i) => {
          const n = i + 1;
          const state =
            n < rung || (n === rung && done) ? "is-done" : n === rung ? "is-next" : "";
          return (
            <i key={n} className={`sk-ladder-pip ${state}`.trim()}>
              {amount > 0 ? `+${amount}` : "✦"}
            </i>
          );
        })}
      </div>
    </div>
  );
}
