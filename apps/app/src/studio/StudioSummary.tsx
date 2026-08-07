import { useMemo } from "react";
import { ScoreIcon } from "../ui/icons.tsx";
import { activityLabel, toolIcon } from "./studioTools.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import {
  buildStudioTimeline,
  formatDuration,
  formatSpan,
  tallyStudioActivity,
} from "../state/studioTime.ts";

/**
 * The leave-the-studio report — a full-screen takeover shown once a session
 * ends, mounted at the app root (like BreakScreen) because you can walk out
 * from the lobby, the break screen, or the studio's trip to the Library.
 *
 * Three numbers, then the story behind them:
 *   • today — every session today, the same figure the studio clock showed;
 *   • this session — what the visit that just ended actually added;
 *   • breaks — wall time the clock was paused, so the gap between "I was in
 *     there an hour" and a 40-minute total has a visible explanation.
 *
 * Below them the session journal, folded twice: into stretches
 * (buildStudioTimeline) and then into one line per activity
 * (tallyStudioActivity) — scales 20m, repertoire 35m, tuning 2m. Deliberately
 * *not* a blow-by-blow: switching tools six times is how practice works, and
 * six rows saying so buries the only thing being asked, which is where the
 * hour went. Nothing is scored here: it reports the session, it doesn't grade it.
 */
export function StudioSummary() {
  const summary = useStudioSession((s) => s.summary);
  const dismiss = useStudioSession((s) => s.dismissSummary);
  // Folded here rather than in the store: hooks must run before the guard below,
  // and this keeps the re-fold to once per finished session.
  const activities = useMemo(
    () =>
      summary
        ? tallyStudioActivity(
            buildStudioTimeline(summary.events, summary.wallMs),
            activityLabel,
          )
        : [],
    [summary],
  );

  if (!summary) return null;

  const { sessionMs, todayMs, breakMs, endedBy } = summary;

  return (
    <div
      className="studio-summary"
      role="dialog"
      aria-modal="true"
      aria-label="Practice session summary"
    >
      <div className="summary-body">
        <h1 className="summary-title">Session wrapped</h1>
        {/* A session the studio closed itself says so — otherwise the report
            arrives out of nowhere and reads like something went wrong. */}
        <p className="summary-sub">
          {endedBy === "break-limit"
            ? "Your break ran out, so we wrapped this session up. Here's how it went."
            : "Here's how that studio visit went."}
        </p>

        <div className="summary-stats">
          <Stat label="This session" value={formatDuration(sessionMs)} accent />
          <Stat label="Practised today" value={formatDuration(todayMs)} />
          <Stat label="On breaks" value={formatDuration(breakMs)} />
        </div>

        <section className="summary-timeline-wrap">
          <h2 className="summary-timeline-head">What you worked on</h2>
          {activities.length ? (
            <ul className="summary-timeline">
              {activities.map((act) => (
                <li key={act.label} className={`summary-row is-${act.kind}`}>
                  <span className="summary-row-icon" aria-hidden="true">
                    {toolIcon(act.iconKey) ?? <ScoreIcon />}
                  </span>
                  <span className="summary-row-label">{act.label}</span>
                  <span className="summary-row-span">{formatSpan(act.totalMs)}</span>
                </li>
              ))}
            </ul>
          ) : (
            /* Unreachable in practice — a reported session always spans time,
               so it always has at least the one free-practice stretch. */
            <p className="hint summary-empty">Nothing to show for this one.</p>
          )}
        </section>
      </div>

      <div className="summary-actions">
        <button className="primary summary-done" onClick={dismiss}>
          Done
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={["summary-stat", accent ? "is-accent" : ""].join(" ")}>
      <span className="summary-stat-value">{value}</span>
      <span className="summary-stat-label">{label}</span>
    </div>
  );
}
