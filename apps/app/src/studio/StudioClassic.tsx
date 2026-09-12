/**
 * Classic — the studio's original shape, and still the default.
 *
 * A stat header (clock → focus → streak, so the eye runs time → attention →
 * reward), the tool shelf, then today's set as a trail you walk down, then the
 * room. Everything is on the page at once, in the order you meet it.
 */
import { ArrowLeftIcon, PauseIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import { clockParts } from "./studioStats.ts";
import { StudioRoom } from "./StudioRoom.tsx";
import { FocusRing, ToolButton, TodaySet, VIS_LABEL, greeting, type StudioLayoutProps } from "./studioParts.tsx";
import { formatSpan } from "../state/studioTime.ts";
import { useTf } from "../i18n.ts";

export function StudioClassic(p: StudioLayoutProps) {
  const tf = useTf();
  const clock = clockParts(p.todayMs);
  const completedSteps = p.steps.filter((s) => p.done.includes(s.id)).length;

  return (
    <div className="studio">
      {/* Stat header: the clock, then focus, then the streak. The ring sits
          between the number and the flame so the eye runs time → attention →
          reward, and the streak lands last as the payoff. */}
      <header className="studio-head">
        <div className="studio-head-top">
          <div className="studio-clock-wrap">
            {/* The label carries the explanation, so a stopped clock is never a
                mystery: the number freezes 10s after the last note, a full 50s
                before the break screen is due to say anything. */}
            <span className="studio-clock-label">
              {p.holding && !p.onBreak ? "Paused — play to resume" : "Practised today"}
            </span>
            <span
              className={[
                "studio-clock",
                p.onBreak ? "is-break" : p.holding ? "is-holding" : "",
              ].join(" ")}
            >
              <b>{clock.h > 0 ? clock.h : clock.m}</b>
              <small>{clock.h > 0 ? "h" : "m"}</small>
              <b>{clock.h > 0 ? String(clock.m).padStart(2, "0") : clock.s}</b>
              <small>{clock.h > 0 ? "m" : "s"}</small>
            </span>
            <span className="studio-head-meta">
              {formatSpan(p.weekMs)} this week · {formatSpan(p.lifetimeMs)} all-time
            </span>
          </div>

          <FocusRing pct={p.focus.pct} />

          {p.streak > 0 && (
            <div className="studio-streak" title={tf("{n} day practice streak", { n: p.streak })}>
              <StreakFlame streak={p.streak} size={24} />
              <b>{p.streak}</b>
              <span>day streak</span>
            </div>
          )}
        </div>

        <div className="studio-head-bottom">
          {p.onBreak ? (
            /* Normally unseen — BreakScreen covers the lobby while the clock is
               paused; kept so the header still reads right for that instant. */
            <span className="studio-break" role="status">
              On a break
            </span>
          ) : (
            <span className="studio-live" role="status">
              <span className="studio-live-dot" aria-hidden="true" />
              {greeting(completedSteps, p.steps.length)}
            </span>
          )}
          {p.shared && <span className={`studio-vis vis-${p.visibility}`}>{VIS_LABEL[p.visibility]}</span>}
          {/* The two ways to stop, wrapped as one block so they travel together:
              beside the greeting where the header is wide, and as a single
              full-width pair of buttons where it isn't — instead of two small
              pills dealt onto the end of a sentence. */}
          <div className="studio-head-actions">
            {/* Step away on purpose, rather than waiting out the idle detector. */}
            {!p.onBreak && (
              <button className="studio-break-btn" onClick={p.onBreakStart}>
                <PauseIcon />
                Take a break
              </button>
            )}
            <button className="studio-leave-btn" onClick={p.onLeave}>
              <ArrowLeftIcon />
              Leave studio
            </button>
          </div>
        </div>
      </header>

      <div className="studio-anytime">
        <h2 className="studio-sec">Tools</h2>
        <div className="studio-chips is-shelf">
          {p.tools.map((t) => (
            <ToolButton key={t.label} tool={t} onLaunch={p.onLaunch} />
          ))}
        </div>
      </div>

      <TodaySet
        steps={p.steps}
        done={p.done}
        next={p.next}
        streak={p.streak}
        bankedToday={p.bankedToday}
        onStart={p.onStartStep}
        onEdit={p.onEditSet}
      />

      {p.shared &&
        (p.room ? (
          <StudioRoom room={p.room} onComment={p.onComment} />
        ) : (
          <p className="hint" style={{ textAlign: "center", margin: 0 }}>
            {p.signedIn
              ? "Sharing your studio — others can drop in to watch."
              : "Sign in to share your studio with others."}
          </p>
        ))}
    </div>
  );
}
