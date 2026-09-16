import { useCallback, useEffect, useRef, useState } from "react";
import { PauseIcon } from "../ui/icons.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import {
  BREAK_LIMIT_MS,
  BREAK_URGENT_MS,
  breakRemainingMs,
  formatDuration,
  todayMs,
} from "../state/studioTime.ts";
import { useBackButton } from "../ui/hardwareBack.ts";

/**
 * The break screen — a full-screen takeover shown whenever the studio practice
 * clock is paused, mounted at the app root so it covers the lobby *and* any
 * tool the session was opened into.
 *
 * A paused clock used to be a one-line caption that was easy to miss, so people
 * kept "practising" against a stopped timer. Now the break is unmissable and has
 * an explicit way out: Resume. That button is the only way out of an idle break,
 * because the mic is released once the clock stops (useStudioPlayingMonitor) —
 * so playing again cannot end it by itself.
 *
 * The break is also *bounded*: five minutes, counted down (BREAK_LIMIT_MS), red
 * for the last one, and when it runs out the studio closes the session itself
 * and hands you the summary. It used to count up with no end, which quietly made
 * "I stepped away for a coffee" and "I left the room an hour ago" the same
 * state — one still-open session that would later be reported as one visit. A
 * countdown says what will happen instead of waiting for you to notice.
 *
 * Two ways in (see useStudioSession):
 *   • the presence detector — a few minutes with no sound, no touch and nothing
 *     playing back (AWAY_AFTER_MS in useStudioTicker). Playing again clears it on
 *     the next tick, so this screen also dismisses itself.
 *   • the player choosing "Take a break" — holds until Resume, whatever the mic
 *     hears.
 *
 * A third pause deliberately does NOT come here: a clock stopped by the SCREEN —
 * parking on a browse screen to pick what to play next, or stepping into Settings.
 * Taking over the Library with a full-screen break would destroy the search that
 * stopped the clock in the first place, so StudioBrowseBar states it in a slim bar
 * instead. That pause can still become this screen if the player then actually
 * walks away, which is what makes it safe for the bar to carry no countdown.
 *
 * What is NOT a way in any more: silence. Silence used to be the only sensor, so
 * sitting through the report at the end of a run — listening back to your own
 * take, which the microphone cannot hear you doing — was ambushed by this screen
 * a minute in, and the minutes were booked against the focus score as attention
 * lost. Being quiet is not being gone.
 */
export function BreakScreen() {
  const session = useStudioSession((s) => s.session);
  const onBreak = useStudioSession((s) => s.onBreak);
  const manual = useStudioSession((s) => s.breakManual);
  const absent = useStudioSession((s) => s.absent);
  // Two clocks, and the takeover counts down the right one. A break the player
  // chose starts when they chose it; an automatic one starts when the room went
  // empty — which is not the same moment as the pause when the clock had already
  // stopped for the screen they were on (see useStudioSession.setAbsent).
  const since = useStudioSession((s) => (s.breakManual ? s.breakSince : s.absentSince));
  const today = useStudioSession((s) => todayMs(s.totals));
  const breaksToday = useStudioSession((s) => todayMs(s.breakTotals));
  const resume = useStudioSession((s) => s.resume);
  const leave = useStudioSession((s) => s.leave);

  // Whether the takeover is up is worked out here rather than by returning early,
  // because the countdown below is a hook and hooks run on every render:
  //
  //   • an ambient session (auto-started by a graded run — see ensureAmbient)
  //     pauses silently. The player never opted into the studio chrome, so a
  //     full-screen takeover would be an ambush. The mini-bar shows "On a break"
  //     instead; walking into the room adopts the session and restores this.
  //     It still ends when the room stays empty — on the same five-minute clock,
  //     from the ticker, with no screen and no summary (expireAmbient) — so a
  //     scale played on Monday is not still an open session on Wednesday.
  //   • a clock stopped by the SCREEN — browsing for something to play, or a trip
  //     to Settings — belongs to the slim bar (StudioBrowseBar). Nobody has gone
  //     anywhere; the app just isn't calling it practice. A break the player
  //     *chose* still takes over — they asked to stop, and the only way back out
  //     of that one is the Resume button below.
  //
  // So the takeover is for exactly two states: a break you asked for, and a room
  // that has gone empty (`absent` — no sound, no touch, nothing playing back; see
  // useStudioTicker). It follows that a screen pause can still become a takeover
  // later, if the player really does walk off while the picker is open — which is
  // how a browse pause finally became something that can close a session.
  //
  // Passing a null `since` while hidden is what keeps the countdown off in those
  // cases: no clock, and nothing that can expire.
  const visible = !!session && onBreak && session.origin !== "ambient" && (manual || absent);

  // Android Back on the break takeover means "I'm back": the same as the resume
  // button, never a hidden pop of the screen underneath (ui/hardwareBack). The
  // claim is made only while the takeover is UP. This component is mounted at
  // the app root for the life of the app, rendering null nearly all of the time,
  // and pressBack() hands the press to the deepest claim with an action — so an
  // unconditional claim here out-ranked the shell's on every screen and turned
  // Back into a silent no-op app-wide. Null is "nothing here to close": the press
  // falls through to whatever is really on screen.
  useBackButton(visible ? resume : null);

  const expire = useCallback(() => {
    // Guarded because React runs effects twice in StrictMode: a second leave()
    // with no session left would clear the summary this one just raised.
    if (useStudioSession.getState().session) leave("break-limit");
  }, [leave]);
  const { elapsedMs, remainingMs } = useBreakCountdown(visible ? since : null, expire);

  if (!visible) return null;

  const urgent = remainingMs <= BREAK_URGENT_MS;

  return (
    <div className="break-screen" role="dialog" aria-modal="true" aria-label="On a break">
      <div className="break-body">
        <span className="break-badge" aria-hidden="true">
          <PauseIcon />
        </span>
        <h1 className="break-title">On a break</h1>
        <p className="break-sub">
          {manual
            ? "Your practice clock is paused. Take five — if the break runs out, we'll wrap this session up for you."
            : "Nothing's been playing, touched or heard for a few minutes, so your practice clock paused."}
        </p>
        <div className="break-clock-wrap">
          <span className="break-clock-label">Break ends in</span>
          <span
            className={["break-clock", urgent ? "is-urgent" : ""].join(" ").trim()}
            role="timer"
            /* Not announced every second — the label and the copy already say
               what the number is doing. */
            aria-live="off"
          >
            {formatDuration(remainingMs)}
          </span>
        </div>
        <p className="break-today">
          On breaks today <strong>{formatDuration(breaksToday + elapsedMs)}</strong>
        </p>
        <p className="break-today">
          Practised today <strong>{formatDuration(today)}</strong>
        </p>
      </div>

      <div className="break-actions">
        <button className="primary break-resume" onClick={resume}>
          Resume practising
        </button>
        <button className="text-btn" onClick={() => leave()}>
          Leave studio
        </button>
      </div>
    </div>
  );
}

/**
 * The break countdown: how long this break has run and how long it has left,
 * re-read once a second, plus a single call to `onExpire` at zero.
 *
 * Both numbers come off the wall clock rather than a decrementing counter, so a
 * phone that slept through the break wakes to the truth — and, if the five
 * minutes went by while it slept, expires on the very first read.
 */
function useBreakCountdown(
  since: number | null,
  onExpire: () => void,
): { elapsedMs: number; remainingMs: number } {
  const [now, setNow] = useState(() => Date.now());
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    if (since == null) return;
    // Per break, not per render: the interval is torn down the moment the break
    // ends (`since` goes null), so this can only fire once for a given break.
    let fired = false;
    const read = () => {
      const t = Date.now();
      setNow(t);
      if (!fired && breakRemainingMs(since, t) <= 0) {
        fired = true;
        expire.current();
      }
    };
    read(); // paint the right value immediately, not a second late
    const id = window.setInterval(read, 1000);
    return () => window.clearInterval(id);
  }, [since]);

  if (since == null) return { elapsedMs: 0, remainingMs: BREAK_LIMIT_MS };
  // Elapsed is capped at the limit for the same reason the banked total is: a
  // break cannot run longer than the break, so a phone that slept for an hour
  // must not flash "on breaks today 1:07" on its way out.
  return {
    elapsedMs: Math.min(Math.max(0, now - since), BREAK_LIMIT_MS),
    remainingMs: breakRemainingMs(since, now),
  };
}
