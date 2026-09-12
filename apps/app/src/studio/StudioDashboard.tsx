/**
 * Dashboard — the room as an instrument panel.
 *
 * A bento of tiles, each answering one question at a glance: how long today,
 * how the week is going, what the focus score is actually made of, where the
 * set stands. It's the opposite bet from Focus — this is for the player who
 * wants the whole picture on one screen and treats practice as something to
 * steer, so it shows numbers the stacked lobby only implies (a week chart, the
 * focus score broken into its three parts, this visit against the whole day).
 *
 * Nothing here is new bookkeeping: every tile reads the same stores the classic
 * header does. The one honest limit is drawn in weekBars — the chart scales
 * against the week's own best day, because the app has no daily goal and a bar
 * chart against an invented target would be a judgement, not a report.
 */
import { ArrowLeftIcon, CheckIcon, PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import { clockParts } from "./studioStats.ts";
import { StudioRoom } from "./StudioRoom.tsx";
import { stepIcon } from "./studioTools.tsx";
import {
  EmptySet,
  VIS_LABEL,
  greeting,
  stepSub,
  streakLabel,
  type StudioLayoutProps,
} from "./studioParts.tsx";
import { stepTitle } from "../state/usePracticeSet.ts";
import { formatSpan } from "../state/studioTime.ts";
import type { DayBar } from "./studioStats.ts";
import { useTf } from "../i18n.ts";

/**
 * This week as columns, Monday → Sunday. The days still to come are empty
 * track rather than missing columns: a chart that only ran up to today would
 * re-scale its own bars every morning, and on a Monday one day's practice
 * would fill the whole tile. Holding seven slots keeps a bar's width meaning
 * the same thing all week, without scoring a day that hasn't happened.
 */
function WeekChart({ bars }: { bars: DayBar[] }) {
  const tf = useTf();
  const total = bars.reduce((n, b) => n + b.ms, 0);
  return (
    <div className="dash-week">
      <div className="dash-week-plot">
        {bars.map((b) => (
          <div
            key={b.day}
            className={[
              "dash-bar-col",
              b.isToday ? "is-today" : "",
              b.isFuture ? "is-future" : "",
            ].join(" ")}
          >
            <div className="dash-bar-track">
              {!b.isFuture && (
                <div
                  className="dash-bar"
                  style={{ height: `${Math.round(b.height * 100)}%` }}
                  role="img"
                  aria-label={tf("{day}: {time}", { day: b.day, time: formatSpan(b.ms) })}
                  title={tf("{day} · {time}", { day: b.day, time: formatSpan(b.ms) })}
                />
              )}
            </div>
            <span className="dash-bar-label">{b.label}</span>
          </div>
        ))}
      </div>
      <span className="dash-tile-foot">{formatSpan(total)} so far this week</span>
    </div>
  );
}

/** One component of the focus score as a bar. Shown as a proportion, never as
 *  a grade — the labels say what was measured, not how well you did. */
function Meter({ label, value }: { label: string; value: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="dash-meter">
      <span className="dash-meter-label">{label}</span>
      <span className="dash-meter-track">
        <span className="dash-meter-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="dash-meter-val">{pct}%</span>
    </div>
  );
}

export function StudioDashboard(p: StudioLayoutProps) {
  const clock = clockParts(p.todayMs);
  const completed = p.steps.filter((s) => p.done.includes(s.id)).length;
  const total = p.steps.length;

  return (
    <div className="studio studio-dash">
      {/* A slim bar, not a stat header — every number lives in the grid, so the
          top of the page is only who you are and how to stop. */}
      <div className="dash-topbar">
        <span className="studio-live" role="status">
          {!p.onBreak && <span className="studio-live-dot" aria-hidden="true" />}
          {p.onBreak ? "On a break" : greeting(completed, total)}
        </span>
        {p.shared && <span className={`studio-vis vis-${p.visibility}`}>{VIS_LABEL[p.visibility]}</span>}
        <div className="studio-head-actions">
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

      <div className="dash-grid">
        {/* Today — the headline the whole app agrees on. */}
        <section className="dash-tile is-clock">
          <h2 className="dash-tile-title">
            {p.holding && !p.onBreak ? "Paused — play to resume" : "Practised today"}
          </h2>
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
          <span className="dash-tile-foot">
            {formatSpan(p.sessionMs)} this visit · {formatSpan(p.lifetimeMs)} all-time
          </span>
        </section>

        {/* Streak — small, because it's a fact rather than a control. */}
        <section className="dash-tile is-streak">
          <h2 className="dash-tile-title">Streak</h2>
          <span className="dash-streak">
            <StreakFlame streak={p.streak} size={26} />
            <b>{p.streak}</b>
          </span>
          <span className="dash-tile-foot">{streakLabel(p.streak, p.bankedToday)}</span>
        </section>

        <section className="dash-tile is-week">
          <h2 className="dash-tile-title">This week</h2>
          <WeekChart bars={p.weekBars} />
        </section>

        {/* Focus, taken apart. The lobby shows one number; here the three
            things it's made of are visible, which is the only way the score can
            be argued with — and it should be arguable. */}
        <section className="dash-tile is-focus">
          <h2 className="dash-tile-title">Focus</h2>
          <span className="dash-focus-num">
            {p.focus.pct == null ? "—" : `${p.focus.pct}%`}
          </span>
          <div className="dash-meters">
            <Meter label="Time on task" value={p.focus.attention} />
            <Meter label="Longest run" value={p.focus.continuity} />
            <Meter label="Uninterrupted" value={p.focus.steadiness} />
          </div>
          {p.focus.pct == null && (
            <span className="dash-tile-foot">A few more minutes of playing and this settles.</span>
          )}
        </section>

        {/* The shelf, compact — the lobby's tiles at tile scale. Half-width, so
            it pairs with Focus instead of leaving a hole beside it. */}
        <section className="dash-tile is-tools">
          <h2 className="dash-tile-title">Tools</h2>
          <div className="dash-tools">
            {p.tools.map((t) => (
              <button
                key={t.label}
                className={`dash-tool hue-${t.hue}`}
                onClick={() => p.onLaunch(t)}
              >
                <span className="studio-tool-icon" aria-hidden="true">
                  {t.icon}
                </span>
                <span className="dash-tool-label">{t.label}</span>
              </button>
            ))}
          </div>
        </section>

        {/* The set, as a compact roster — the trail's job done in a tile. */}
        <section className="dash-tile is-set">
          <div className="dash-tile-head">
            <h2 className="dash-tile-title">Today's set</h2>
            {total > 0 && (
              <span className="dash-set-count">
                {completed} / {total}
              </span>
            )}
          </div>
          {total === 0 ? (
            <EmptySet onEdit={p.onEditSet} />
          ) : (
            <>
              <ul className="dash-steps">
                {p.steps.map((s) => {
                  const isDone = p.done.includes(s.id);
                  const isNext = s.id === p.next?.id;
                  return (
                    <li key={s.id}>
                      <button
                        className={[
                          "dash-step",
                          isDone ? "is-done" : isNext ? "is-next" : "",
                        ].join(" ")}
                        onClick={() => p.onStartStep(s)}
                      >
                        <span className="dash-step-ico" aria-hidden="true">
                          {isDone ? <CheckIcon /> : stepIcon(s.kind)}
                        </span>
                        <span className="dash-step-text">
                          <span className="dash-step-title">{stepTitle(s)}</span>
                          <span className="dash-step-sub">{stepSub(s)}</span>
                        </span>
                        {isNext && <PlayIcon />}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <button className="text-btn dash-set-edit" onClick={p.onEditSet}>
                Edit today's set
              </button>
            </>
          )}
        </section>

        {p.shared && (
          <section className="dash-tile is-room">
            {p.room ? (
              <StudioRoom room={p.room} onComment={p.onComment} />
            ) : (
              <p className="hint" style={{ margin: 0 }}>
                {p.signedIn
                  ? "Sharing your studio — others can drop in to watch."
                  : "Sign in to share your studio with others."}
              </p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
