import { ChevronRightIcon, PauseIcon } from "../ui/icons.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatDuration, todayMs } from "../state/studioTime.ts";

/**
 * The browse bar — what the studio says while you're on a screen you use to pick
 * what to practise (today's set, or the Library reached from the studio).
 *
 * Those screens used to be the studio's blind spot. The clock stopped there after
 * 60s like anywhere else, but the studio's chrome did not follow you onto them:
 * a pushed screen rendered no BreakScreen and no mini-bar at all, so the stop was
 * completely silent, and on the Library the full-screen break instead ambushed
 * the search you had come to do. Either way people carried on practising against
 * a stopped clock.
 *
 * So this replaces the takeover for a browse pause (see useStudioSession
 * `browsing`): a slim, always-on-screen bar that states the clock's actual state
 * rather than interrupting. It has no Resume button on purpose — you don't resume
 * out of a browse pause, you either walk back to a tool or start playing, and the
 * loudness monitor (useStudioPlayingMonitor) keeps listening precisely so the
 * second one works. When it hears you, this flips to "counting" on its own.
 */
export function StudioBrowseBar({ onReturn }: { onReturn: () => void }) {
  const session = useStudioSession((s) => s.session);
  const browsing = useStudioSession((s) => s.browsing);
  const paused = useStudioSession((s) => s.onBreak);
  const manual = useStudioSession((s) => s.breakManual);
  // Heard, then gone quiet past the billing grace. The bar used to keep saying
  // "counting" through this, because it only ever looked at `onBreak` — so the
  // one stretch where the clock stops without a break was also the one stretch
  // this bar got wrong, in the direction that matters most.
  const holding = useStudioSession((s) => s.holding);
  // Which kind of not-practising screen this is — the bar is the only thing that
  // says so, and "paused while you browse" is plainly wrong over Settings.
  const kind = useStudioSession((s) => s.screenKind);
  // The player has actually gone: the full-screen break is up over this bar with
  // a countdown on it, so the bar has nothing left to add.
  const absent = useStudioSession((s) => s.absent);
  const today = useStudioSession((s) => todayMs(s.totals));

  // An ambient session (auto-started by a graded run) keeps the studio chrome
  // away until the player walks in — the mini-bar speaks for it instead, same
  // rule as BreakScreen.
  if (!session || !browsing || absent || session.origin === "ambient") return null;

  const stopped = paused || holding;
  const label = manual
    ? "You're on a break"
    : paused
      ? kind === "away"
        ? "Paused — this isn't practice time"
        : "Paused while you browse"
      : holding
        ? "Paused — play to resume"
        : "Counting — we can hear you playing";

  return (
    <button
      className={["studio-browse-bar", stopped ? "is-paused" : "is-live"].join(" ")}
      onClick={onReturn}
      aria-label="Back to your studio"
    >
      <span className="studio-browse-mark" aria-hidden="true">
        {stopped ? <PauseIcon /> : <span className="studio-browse-dot" />}
      </span>
      <span className="studio-browse-text">
        <span className="studio-browse-label">{label}</span>
        <span className="studio-browse-sub">
          Practised today <strong>{formatDuration(today)}</strong>
        </span>
      </span>
      <ChevronRightIcon />
    </button>
  );
}
