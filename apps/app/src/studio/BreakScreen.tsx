import { useEffect, useState } from "react";
import { PauseIcon } from "../ui/icons.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatDuration, todayMs } from "../state/studioTime.ts";

/**
 * The break screen — a full-screen takeover shown whenever the studio practice
 * clock is paused, mounted at the app root so it covers the lobby *and* any
 * tool the session was opened into.
 *
 * A paused clock used to be a one-line caption that was easy to miss, so people
 * kept "practising" against a stopped timer. Now the break is unmissable and has
 * an explicit way out: Resume. That button matters most in the lobby, where the
 * mic is released on break (see useLobbyPlayingMonitor) and playing therefore
 * can't end the break by itself.
 *
 * Two ways in (see useStudioSession):
 *   • the idle detector — a minute of silence (useStudioTicker). Playing again
 *     clears it on the next tick, so this screen also dismisses itself.
 *   • the player choosing "Take a break" — holds until Resume, whatever the mic
 *     hears.
 */
export function BreakScreen() {
  const session = useStudioSession((s) => s.session);
  const onBreak = useStudioSession((s) => s.onBreak);
  const manual = useStudioSession((s) => s.breakManual);
  const since = useStudioSession((s) => s.breakSince);
  const today = useStudioSession((s) => todayMs(s.totals));
  const resume = useStudioSession((s) => s.resume);
  const leave = useStudioSession((s) => s.leave);
  const awayMs = useAwayMs(since);

  // An ambient session (auto-started by a graded run — see ensureAmbient)
  // pauses silently: the player never opted into the studio chrome, so a
  // full-screen takeover would be an ambush. The mini-bar shows "On a break"
  // instead; walking into the room adopts the session and restores this screen.
  if (!session || !onBreak || session.origin === "ambient") return null;

  return (
    <div className="break-screen" role="dialog" aria-modal="true" aria-label="On a break">
      <div className="break-body">
        <span className="break-badge" aria-hidden="true">
          <PauseIcon />
        </span>
        <h1 className="break-title">On a break</h1>
        <p className="break-sub">
          {manual
            ? "Your practice clock is paused. Take your time — nothing is being counted."
            : "It's been quiet for a minute, so your practice clock paused."}
        </p>
        <div className="break-clock-wrap">
          <span className="break-clock-label">Away for</span>
          <span className="break-clock">{formatDuration(awayMs)}</span>
        </div>
        <p className="break-today">
          Practised today <strong>{formatDuration(today)}</strong>
        </p>
      </div>

      <div className="break-actions">
        <button className="primary break-resume" onClick={resume}>
          Resume practising
        </button>
        <button className="text-btn" onClick={leave}>
          Leave studio
        </button>
      </div>
    </div>
  );
}

/** Wall ms since the break began, re-rendered once a second. */
function useAwayMs(since: number | null): number {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    if (since == null) {
      setMs(0);
      return;
    }
    const read = () => setMs(Math.max(0, Date.now() - since));
    read(); // paint the right value immediately, not a second late
    const id = window.setInterval(read, 1000);
    return () => window.clearInterval(id);
  }, [since]);
  return ms;
}
