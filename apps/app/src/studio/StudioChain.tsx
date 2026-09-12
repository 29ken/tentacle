/**
 * Chain — the room with one job: get today lit.
 *
 * Intensity is not what makes a musician; frequency is. But every metric a
 * practice app usually shows — minutes, focus, scores — rewards the good day
 * and quietly punishes the bad one, which is exactly backwards, because the bad
 * day is the one where the habit is actually won or lost. Ten unwilling minutes
 * on a Tuesday you didn't want to play is worth more than a triumphant Sunday
 * hour, and no dashboard has ever said so.
 *
 * This room says so. The calendar is the page, five honest minutes fills a
 * square the same as an hour does (only darker), and the only sentence on it is
 * about today. What you're protecting is a row of days, which is the one thing
 * about practice that stays inside your control when everything else about the
 * playing is going badly.
 *
 * It counts practice TIME, not graded takes — deliberately a different measure
 * from the app's streak, so it says "days in a row" and never "streak".
 */
import { ArrowLeftIcon, PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { chainGrid } from "./studioChain.ts";
import { stepTitle } from "../state/usePracticeSet.ts";
import { formatSpan } from "../state/studioTime.ts";
import { EmptySet, type StudioLayoutProps } from "./studioParts.tsx";
import { useTf } from "../i18n.ts";

const WEEKS = 10;
const DAY_INITIALS = ["M", "T", "W", "T", "F", "S", "S"];

export function StudioChain(p: StudioLayoutProps) {
  const tf = useTf();
  const cols = chainGrid(p.daily, new Date(), WEEKS);
  const { length, litToday, atRisk, best } = p.chain;

  // One sentence, and it is always about today — never a scolding about the
  // days behind you, which you can no longer do anything about.
  const headline = litToday
    ? length === 1
      ? "Today's lit. That's the chain started."
      : `${length} days in a row. Today's already lit.`
    : atRisk
      ? length === 1
        ? "One day on the board. Keep it going today."
        : `${length} days in a row — today isn't lit yet.`
      : "Nothing on the board yet. Today can be day one.";

  return (
    <div className="studio studio-chain">
      <header className="chain-head">
        <div className="chain-head-main">
          <span className={["chain-count", litToday ? "is-lit" : ""].join(" ")}>{length}</span>
          <span className="chain-head-text">
            <b>{length === 1 ? "day" : "days"} in a row</b>
            <span>{best > length ? `your best is ${best}` : "your best run yet"}</span>
          </span>
        </div>
        <div className="studio-head-actions">
          {!p.onBreak && (
            <button className="studio-break-btn" onClick={p.onBreakStart}>
              <PauseIcon />
              Break
            </button>
          )}
          <button className="studio-leave-btn" onClick={p.onLeave}>
            <ArrowLeftIcon />
            Leave
          </button>
        </div>
      </header>

      <p className={["chain-line", atRisk ? "is-risk" : ""].join(" ")}>{headline}</p>

      {/* The calendar. Weeks run left to right, days top to bottom — a wall
          calendar's shape, so a gap reads as a gap. */}
      <div className="chain-grid-wrap">
        <div className="chain-days" aria-hidden="true">
          {DAY_INITIALS.map((d, i) => (
            <span key={i}>{d}</span>
          ))}
        </div>
        <div className="chain-grid" role="img" aria-label={tf("{n} days practised in a row", { n: length })}>
          {cols.map((week, i) => (
            <div className="chain-week" key={i}>
              {week.map((c) => (
                <span
                  key={c.day}
                  className={[
                    "chain-cell",
                    `lv-${c.level}`,
                    c.isToday ? "is-today" : "",
                    c.isFuture ? "is-future" : "",
                  ].join(" ")}
                  title={c.isFuture ? c.day : `${c.day} · ${formatSpan(c.ms)}`}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* The only button that matters, and it says what lighting today costs. */}
      <div className="chain-act">
        {p.steps.length === 0 ? (
          <EmptySet onEdit={p.onEditSet} />
        ) : p.next ? (
          <button className="chain-go" onClick={() => p.onStartStep(p.next!)}>
            <PlayIcon />
            {litToday ? `Keep going — ${stepTitle(p.next)}` : `Light today up — ${stepTitle(p.next)}`}
          </button>
        ) : (
          <p className="chain-done">
            Today's set is done and the square is yours. Anything more is a bonus.
          </p>
        )}
        <span className="chain-cost">
          {litToday
            ? `${formatSpan(p.todayMs)} on the clock today.`
            : "A single honest minute counts — that's the whole rule."}
        </span>
      </div>
    </div>
  );
}
