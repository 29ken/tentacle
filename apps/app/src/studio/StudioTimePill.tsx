import { useEffect, useState } from "react";
import { PauseIcon } from "../ui/icons.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatDuration, todayMs } from "../state/studioTime.ts";
import { useTf } from "../i18n.ts";

/**
 * The practice clock, said quietly on the screens you actually play on.
 *
 * The studio already had two ways of saying "you're being timed" — the mini-bar
 * above the nav, and the browse bar while you pick what to play — and neither of
 * them reaches a tool. A pushed screen (tuner, metronome, scales, a play session)
 * renders no mini-bar at all, and a full-screen reader portals over the whole tab
 * shell, so the one place the clock was invisible was the sheet music you opened
 * to practise from. People were being timed with nothing on screen to say so, and
 * no way to see the number without leaving what they were doing.
 *
 * So: a pill, not a bar. It has to survive being looked at for an hour, which
 * rules out anything that takes space from the page — it sits in the top-left
 * corner under whatever bar the screen has, small and half-faded, out of the way
 * of the reader's own chrome (its top bar is full-width, its settings menu drops
 * from the RIGHT, so the left corner below both is the one spot free in both
 * readers).
 *
 * It says one thing at a time, and only says more when something changed:
 *   • it arrives with a word — "Timing your practice" — so the first sighting
 *     explains itself rather than being a mystery number in a corner;
 *   • six seconds later the word goes and the pill shrinks to a dot and the
 *     clock, which is all a glance needs;
 *   • when the clock stops counting it speaks up again, because THAT is the
 *     moment worth interrupting for — the number freezing with no explanation is
 *     exactly the bug-looking silence this exists to prevent.
 *
 * Tapping it goes back to the studio, like the mini-bar it stands in for.
 */

/** How long the pill states its case before shrinking back to a dot + the clock. */
const ANNOUNCE_MS = 6_000;

export function StudioTimePill({ show, onReturn }: { show: boolean; onReturn: () => void }) {
  const tf = useTf();
  const active = useStudioSession((s) => s.session !== null);
  const onBreak = useStudioSession((s) => s.onBreak);
  // Quiet past the billing grace: not a break, but not counting either.
  const holding = useStudioSession((s) => s.holding);
  const today = useStudioSession((s) => todayMs(s.totals));

  const live = show && active;
  const counting = !onBreak && !holding;

  // Announce on arrival AND on every change of state — a clock that stops has to
  // say so in words, not by quietly freezing a number.
  const [wide, setWide] = useState(true);
  useEffect(() => {
    if (!live) return;
    setWide(true);
    const id = window.setTimeout(() => setWide(false), ANNOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [live, counting]);

  if (!live) return null;

  const clock = formatDuration(today);
  const label = counting ? "Timing your practice" : "Paused — play to resume";

  return (
    <button
      className={[
        "studio-pill",
        counting ? "is-counting" : "is-paused",
        wide ? "is-wide" : "",
      ].join(" ")}
      onClick={onReturn}
      /* The whole sentence lives here, so a screen reader gets the state and the
         number whether or not the label happens to be showing. */
      aria-label={
        counting
          ? tf("Practice clock running — practised today {time}. Back to your studio.", { time: clock })
          : tf("Practice clock paused — practised today {time}. Back to your studio.", { time: clock })
      }
    >
      <span className="studio-pill-mark" aria-hidden="true">
        {counting ? <span className="studio-pill-dot" /> : <PauseIcon />}
      </span>
      <span className="studio-pill-time" aria-hidden="true">
        {clock}
      </span>
      <span className="studio-pill-label" aria-hidden="true">
        {label}
      </span>
    </button>
  );
}
