import { useMemo } from "react";
import { ScoreIcon } from "../ui/icons.tsx";
import { activityLabel, toolIcon } from "./studioTools.tsx";
import { GlimmerPresent } from "./GlimmerPresent.tsx";
import { sessionGlimmers } from "./sessionGlimmers.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useTheme } from "../state/useTheme.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDeepState } from "../skins/deep/deepState.ts";
import {
  buildStudioTimeline,
  formatDuration,
  formatSpan,
  tallyStudioActivity,
} from "../state/studioTime.ts";
import { useBackButton } from "../ui/hardwareBack.ts";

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
  // Android Back closes the summary, like Done — but only while a summary is
  // showing. This component is mounted at the app root for the life of the app
  // and renders null between sessions; a claim held through that would out-rank
  // the shell's (and BreakScreen's) on every screen, so Back would call this
  // no-op dismiss instead of popping the screen the player is looking at. A null
  // claim lets the press fall through (ui/hardwareBack).
  useBackButton(summary ? dismiss : null);
  // The present, on exactly the terms the purse itself appears on (SkinHome):
  // The Deep, signed in, with an Inky adopted. Glimmers accrue for everyone —
  // the balance is derived from studio minutes whatever skin is on — but they
  // are only visible and only spendable here, and a reward you cannot see or
  // spend is a puzzle rather than a prize. A player who arrives in The Deep
  // later finds every one of those glimmers waiting, unannounced but intact.
  const skin = useTheme((s) => s.skin);
  const signedIn = useCommunityAuth((s) => s.token != null && s.user != null);
  const adopted = useDeepState((s) => s.adopted);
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
  const glimmers =
    skin === "deep" && signedIn && adopted != null
      ? sessionGlimmers(todayMs, sessionMs)
      : 0;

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

        {/* Above the stats, not below: the tiles are the account of the visit,
            and the present is what the visit was worth. A reward buried under
            a timeline is a reward half the players never scroll to. */}
        {glimmers > 0 && <GlimmerPresent amount={glimmers} />}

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
