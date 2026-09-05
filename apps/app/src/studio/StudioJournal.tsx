/**
 * Journal — the room as a log of the visit you're currently having.
 *
 * The other three layouts are arranged by category: clock here, tools there,
 * set below. This one is arranged by TIME. It reads down the page in the order
 * things happened — walked in, tuned for two minutes, scales for twenty, took a
 * break — with the stretch you're in still open at the bottom and the next step
 * waiting under it.
 *
 * That shape earns its place because the app already keeps this journal: the
 * session records its own tool and break transitions for the student model, and
 * the leave summary folds them into "what you worked on". Showing it live turns
 * a report you get on the way out into something you can look at mid-session —
 * which is the honest answer to "where has this hour gone", and the layout to
 * pick if you practise in long, mixed sessions.
 *
 * The tools sit on a dock pinned to the bottom edge rather than in a shelf up
 * top: in a page that grows downward all day, a fixed shelf would be scrolled
 * away from exactly when you wanted it.
 */
import { ArrowLeftIcon, CheckIcon, PauseIcon, PlayIcon, ScoreIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import { StudioRoom } from "./StudioRoom.tsx";
import { toolIcon } from "./studioTools.tsx";
import { EmptySet, stepSub, streakLabel, type StudioLayoutProps } from "./studioParts.tsx";
import { stepTitle } from "../state/usePracticeSet.ts";
import { formatDuration, formatSpan, type StudioSegment } from "../state/studioTime.ts";
import { appLocale } from "../i18n.ts";

/** Where a stretch sits in the visit: "+12:31" after walking in. Deliberately
 *  relative — the wall clock time you started tuning is not the question this
 *  page answers. */
function at(ms: number): string {
  return `+${formatDuration(ms)}`;
}

/** One stretch of the visit. The last row is still running, so it gets the live
 *  dot and its duration reads as "so far". */
function LogRow({ seg, live }: { seg: StudioSegment; live: boolean }) {
  const icon = seg.kind === "break" ? <PauseIcon /> : (toolIcon(seg.label) ?? <ScoreIcon />);
  return (
    <li className={["log-row", `is-${seg.kind}`, live ? "is-live" : ""].join(" ")}>
      <span className="log-at">{at(seg.atMs)}</span>
      <span className="log-dot" aria-hidden="true">
        {icon}
      </span>
      <span className="log-text">
        <span className="log-label">{seg.label}</span>
        <span className="log-span">
          {formatSpan(seg.durationMs)}
          {live ? " so far" : ""}
        </span>
      </span>
    </li>
  );
}

export function StudioJournal(p: StudioLayoutProps) {
  const completed = p.steps.filter((s) => p.done.includes(s.id)).length;
  const watching = p.room ? p.room.occupants.filter((o) => o.role !== "owner").length : 0;

  return (
    <div className="studio studio-journal">
      {/* The visit's own header: how long you've been in, and the two ways out.
          The daily clock is deliberately secondary here — this page is about
          THIS session, and today's total is one line inside the log's foot. */}
      <header className="log-head">
        <div className="log-head-main">
          <span className="log-head-label">
            {p.onBreak ? "On a break" : p.holding ? "Paused — play to resume" : "This session"}
          </span>
          <span
            className={[
              "log-head-time",
              p.onBreak ? "is-break" : p.holding ? "is-holding" : "",
            ].join(" ")}
          >
            {formatDuration(p.sessionMs)}
          </span>
        </div>
        {p.streak > 0 && (
          <span className="log-head-streak" title={streakLabel(p.streak, p.bankedToday)}>
            <StreakFlame streak={p.streak} size={20} />
            {p.streak}
          </span>
        )}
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

      {p.shared && watching > 0 && (
        <p className="log-watching" role="status">
          {watching === 1 ? "1 person is watching" : `${watching} people are watching`}
        </p>
      )}

      <div className="log-scroll">
        {/* When you walked in, as a caption rather than a row: the first
            stretch already starts at +0:00, and two entries stamped +0:00 read
            as the log having stuttered. */}
        <p className="log-start">
          Walked in at{" "}
          {new Date(p.session.startedAt).toLocaleTimeString(appLocale(), {
            hour: "numeric",
            minute: "2-digit",
          })}
        </p>
        <ol className="studio-log">
          {p.segments.map((seg, i) => (
            <LogRow
              key={`${seg.atMs}-${seg.label}-${i}`}
              seg={seg}
              live={i === p.segments.length - 1}
            />
          ))}
        </ol>

        {/* What's still ahead, at the foot of the log where the next thing to
            happen belongs. */}
        <section className="log-next">
          {p.steps.length === 0 ? (
            <EmptySet onEdit={p.onEditSet} />
          ) : p.next ? (
            <>
              <div className="log-next-head">
                <h2 className="log-next-title">Up next</h2>
                <span className="log-next-count">
                  {completed} of {p.steps.length} done
                </span>
              </div>
              <button className="log-next-card" onClick={() => p.onStartStep(p.next!)}>
                <span className="log-next-name">{stepTitle(p.next)}</span>
                <span className="log-next-sub">{stepSub(p.next)}</span>
                <span className="log-next-go">
                  <PlayIcon />
                  Start
                </span>
              </button>
              <button className="text-btn" onClick={p.onEditSet}>
                Edit today's set
              </button>
            </>
          ) : (
            <div className="log-next-done">
              <span className="log-done-dot" aria-hidden="true">
                <CheckIcon />
              </span>
              <b>Set complete</b>
              <span>{streakLabel(p.streak, p.bankedToday)}</span>
            </div>
          )}
        </section>

        <p className="log-foot">
          {formatSpan(p.todayMs)} practised today · {formatSpan(p.weekMs)} this week
        </p>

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

      {/* The dock. Pinned to the bottom edge so the tools stay under your thumb
          however far the log has grown. */}
      <nav className="log-dock" aria-label="Tools">
        {p.tools.map((t) => (
          <button
            key={t.label}
            className={`log-dock-btn hue-${t.hue}`}
            onClick={() => p.onLaunch(t)}
          >
            <span className="log-dock-ico" aria-hidden="true">
              {t.icon}
            </span>
            <span className="log-dock-label">{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
