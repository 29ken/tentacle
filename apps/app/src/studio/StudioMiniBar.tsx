import { ChevronRightIcon } from "../ui/icons.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatDuration, todayMs } from "../state/studioTime.ts";

/**
 * "You're in the Studio" bar — shown above the bottom nav whenever a studio
 * session is open but you've navigated to another tab, like a music app's
 * mini-player. Surfaces the live practice clock (or a break state) so the
 * session is never forgotten, and taps straight back into the Studio.
 */
export function StudioMiniBar({ onReturn }: { onReturn: () => void }) {
  const onBreak = useStudioSession((s) => s.onBreak);
  // Gone quiet, but not away — the clock is holding rather than on a break.
  const holding = useStudioSession((s) => s.holding);
  // Auto-started by a graded run (ensureAmbient): the player never walked
  // through the studio door, so the bar says what's true — a practice session
  // is counting — rather than claiming they're "in" a studio.
  const ambient = useStudioSession((s) => s.session?.origin === "ambient");
  const today = useStudioSession((s) => todayMs(s.totals));

  return (
    <button
      className={["studio-minibar", onBreak ? "is-break" : holding ? "is-holding" : ""].join(" ")}
      onClick={onReturn}
      aria-label="Return to your studio"
    >
      <span className="studio-minibar-dot" aria-hidden="true" />
      <span className="studio-minibar-label">
        {onBreak
          ? "On a break"
          : holding
            ? "Paused — play to resume"
            : ambient
              ? "Practice session"
              : "In the studio"}
      </span>
      <span className="studio-minibar-time">{formatDuration(today)}</span>
      <span className="studio-minibar-chev" aria-hidden="true">
        <ChevronRightIcon />
      </span>
    </button>
  );
}
