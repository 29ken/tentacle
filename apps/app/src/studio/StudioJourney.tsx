/**
 * Journey — the room that answers "am I actually getting better?"
 *
 * People don't quit an instrument because it's hard. They quit because they
 * believe they aren't going anywhere, and that belief is nearly always false
 * and always invisible: progress on a violin moves in months, and a practice
 * room only ever shows you today. Today is genuinely indistinguishable from
 * yesterday — which is why a player eight months in, who has improved
 * enormously, can be certain they've stalled.
 *
 * So this room refuses to show today at all. It shows the months: when you
 * started, the hours behind you, the pieces you've played, and — the one that
 * actually settles the argument — your first takes against your recent ones,
 * side by side.
 *
 * That comparison is the whole reason the room exists, so it is held to a
 * standard: below MIN_COMPARE graded takes there isn't enough evidence, and it
 * says that instead of printing a number a single bad afternoon could reverse.
 * Encouragement it can't back up is exactly the thing this room is against.
 */
import { ArrowLeftIcon, PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import { MIN_COMPARE } from "./studioJourney.ts";
import { stepTitle } from "../state/usePracticeSet.ts";
import type { StudioLayoutProps } from "./studioParts.tsx";

/** "8 months", "3 weeks", "11 days" — the coarsest true unit. */
function since(days: number): string {
  if (days < 14) return `${days} ${days === 1 ? "day" : "days"}`;
  if (days < 60) return `${Math.round(days / 7)} weeks`;
  if (days < 365) return `${Math.round(days / 30)} months`;
  const y = days / 365;
  return y < 2 ? "a year" : `${Math.floor(y)} years`;
}

function Fact({ value, label }: { value: string; label: string }) {
  return (
    <div className="jr-fact">
      <span className="jr-fact-value">{value}</span>
      <span className="jr-fact-label">{label}</span>
    </div>
  );
}

export function StudioJourney(p: StudioLayoutProps) {
  const j = p.journey;
  const improved = j.then != null && j.now != null ? j.now - j.then : null;

  return (
    <div className="studio studio-jr">
      <header className="jr-head">
        <span className="jr-kicker">
          {j.startedAt ? `Playing for ${since(j.daysSince)}` : "Your journey starts here"}
        </span>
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

      <div className="jr-scroll">
        {/* The hours, as a road with the next marker on it. Not a goal you're
            failing — a distance you've already walked. */}
        <section className="jr-hours">
          <span className="jr-hours-num">{j.hours}</span>
          <span className="jr-hours-unit">hours at the instrument</span>
          {/* Both ends are labelled on purpose. A bar measured only against the
              mark ahead reads as "you've barely started" the day after you pass
              a rung — which is the exact discouragement this room exists to
              correct. With the mark behind it shown too, a nearly-empty bar
              reads as "just cleared 50", which is what it means. */}
          <div className="jr-road">
            <div className="jr-road-fill" style={{ width: `${Math.round(j.fracToNext * 100)}%` }} />
            <span className="jr-road-from">{j.prevHours}h</span>
            <span className="jr-road-mark">{j.nextHours}h</span>
          </div>
        </section>

        {/* The argument-settler. */}
        <section className="jr-then-now">
          <h2 className="jr-h2">Then and now</h2>
          {improved != null ? (
            <>
              <div className="jr-compare">
                <div className="jr-side">
                  <span className="jr-side-num">{j.then}</span>
                  <span className="jr-side-label">first takes</span>
                </div>
                <span className="jr-arrow" aria-hidden="true">
                  →
                </span>
                <div className="jr-side is-now">
                  <span className="jr-side-num">{j.now}</span>
                  <span className="jr-side-label">lately</span>
                </div>
              </div>
              <p className="jr-verdict">
                {improved > 2
                  ? `That's ${improved} points better than when you started. You are not imagining it.`
                  : improved < -2
                    ? "Down a little on your early takes — which usually means you're playing harder music now, not worse."
                    : "Holding steady — and the pieces underneath it have almost certainly got harder."}
              </p>
            </>
          ) : (
            <p className="hint jr-notyet">
              {j.takes === 0
                ? "Record a take and this fills in. It compares your earliest takes with your recent ones."
                : `${j.takes} of ${MIN_COMPARE} graded takes. A comparison built on fewer would swing on one bad afternoon, so it waits.`}
            </p>
          )}
        </section>

        <section className="jr-facts">
          <Fact value={String(j.pieces)} label={j.pieces === 1 ? "piece played" : "pieces played"} />
          <Fact value={String(j.takes)} label="graded takes" />
          <Fact value={String(p.streak)} label="day streak" />
        </section>

        {p.streak > 0 && (
          <p className="jr-streak">
            <StreakFlame streak={p.streak} size={18} />
            {p.bankedToday ? "Today is on the record." : "Today isn't on the record yet."}
          </p>
        )}

        {p.next && (
          <button className="jr-go" onClick={() => p.onStartStep(p.next!)}>
            <PlayIcon />
            Add to it — {stepTitle(p.next)}
          </button>
        )}
      </div>
    </div>
  );
}
