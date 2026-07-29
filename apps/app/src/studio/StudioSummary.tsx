import { useMemo } from "react";
import { PauseIcon, ScoreIcon } from "../ui/icons.tsx";
import { toolIcon } from "./studioTools.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import {
  buildStudioTimeline,
  formatDuration,
  formatSpan,
  type StudioSegment,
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
 * The timeline below is the session journal folded into stretches (see
 * buildStudioTimeline) — what was open when, breaks included. Nothing is
 * scored here: it reports the session, it doesn't grade it.
 */
export function StudioSummary() {
  const summary = useStudioSession((s) => s.summary);
  const dismiss = useStudioSession((s) => s.dismissSummary);
  // Folded here rather than in the store: hooks must run before the guard below,
  // and this keeps the re-fold to once per finished session.
  const timeline = useMemo(
    () => (summary ? buildStudioTimeline(summary.events, summary.wallMs) : []),
    [summary],
  );

  if (!summary) return null;

  const { sessionMs, todayMs, breakMs } = summary;

  return (
    <div
      className="studio-summary"
      role="dialog"
      aria-modal="true"
      aria-label="Practice session summary"
    >
      <div className="summary-body">
        <h1 className="summary-title">Session wrapped</h1>
        <p className="summary-sub">Here's how that studio visit went.</p>

        <div className="summary-stats">
          <Stat label="This session" value={formatDuration(sessionMs)} accent />
          <Stat label="Practised today" value={formatDuration(todayMs)} />
          <Stat label="On breaks" value={formatDuration(breakMs)} />
        </div>

        <section className="summary-timeline-wrap">
          <h2 className="summary-timeline-head">What you worked on</h2>
          {timeline.length ? (
            <ol className="summary-timeline">
              {timeline.map((seg, i) => (
                <li
                  key={`${seg.atMs}-${seg.label}-${i}`}
                  className={`summary-row is-${seg.kind}`}
                >
                  <span className="summary-row-at">{formatDuration(seg.atMs)}</span>
                  <span className="summary-row-icon" aria-hidden="true">
                    {segIcon(seg)}
                  </span>
                  <span className="summary-row-label">{seg.label}</span>
                  <span className="summary-row-span">{formatSpan(seg.durationMs)}</span>
                </li>
              ))}
            </ol>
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

/** A tool wears its own tile icon; the lobby and breaks get the generic pair. */
function segIcon(seg: StudioSegment) {
  if (seg.kind === "break") return <PauseIcon />;
  return (seg.kind === "tool" ? toolIcon(seg.label) : null) ?? <ScoreIcon />;
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={["summary-stat", accent ? "is-accent" : ""].join(" ")}>
      <span className="summary-stat-value">{value}</span>
      <span className="summary-stat-label">{label}</span>
    </div>
  );
}
