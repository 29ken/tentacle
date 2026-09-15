/**
 * Studio practice clock — runs at the app root (mounted once in App), NOT in
 * StudioView, because opening a tool unmounts the karaoke tab while the session
 * must keep counting.
 *
 * Every second, while a session is open and the app is foregrounded, it asks two
 * separate questions. Keeping them separate is the whole design: they used to be
 * one question with one sensor, and that is what made the studio wrong.
 *
 *   1. IS ANYONE HERE? — `msSinceActivity`: the longest of a tone at the mic
 *      (audio/playingSignal), a hand on the app, and the app's own playback
 *      (studio/activitySignal). Past AWAY_AFTER_MS with none of the three, the
 *      room is empty: break mode, the full-screen BreakScreen, and the countdown
 *      that eventually closes the session.
 *
 *   2. IS THIS SECOND PRACTICE? — what the screen is for (studio/studioScreens)
 *      decides what may answer:
 *        • a practice screen counts any of the three signals, because practice is
 *          not only playing. Listening back to the take you just recorded, reading
 *          the report of a run, working out a fingering, marking a bar — all
 *          silent, all practice;
 *        • a browse or away screen counts only a tone. Scrolling the piece list
 *          is not practice however busy the scrolling is; picking the violin back
 *          up while it is open IS, and restarts the clock on its own.
 *      Whatever answers, only the part of the tick the billing grace covers is
 *      banked (see studioTime's billableMs); the rest is booked as idle.
 *
 * What used to happen instead: one sensor (was there a tone?) answered both. Sixty
 * seconds without one stopped the clock and took the screen over, wherever you
 * were and whatever you were doing — so the screen at the end of every graded run,
 * where you sit and listen to your own take, was ambushed by "It's been quiet for
 * a minute" one minute into playback, with the minutes booked against the focus
 * score as attention lost. Meanwhile a session left open on the Settings screen
 * billed half a minute of grace as practice, because nothing said Settings is not
 * a place you practise.
 *
 * A break the player *chose* (studio store `breakManual`) is not the detector's
 * to end — the tick just holds the clock until resume().
 *
 * Background time is never counted; totals are flushed to disk on backgrounding.
 * It is not ignored either: an ambient session — one a graded run started, with
 * no takeover to count it down — ends on the next tick after a stretch the app
 * missed that outlasts the away threshold and the break limit together, since
 * that is when the takeover would have closed a deliberate one (see studioTick).
 */
import { useEffect } from "react";
import { markPlaying, msSincePlaying } from "../audio/playingSignal.ts";
import { markPresence, msSinceActivity } from "../studio/activitySignal.ts";
import type { StudioScreenKind } from "../studio/studioScreens.ts";
import { billableMs, BREAK_LIMIT_MS } from "./studioTime.ts";
import { useStudioSession } from "./useStudioSession.ts";

const TICK_MS = 1000;
/**
 * No sound, no touch, nothing playing back for this long → the player has left:
 * break mode, and the takeover with its countdown to closing the session.
 *
 * Three minutes, where silence alone used to get sixty seconds. The threshold
 * could afford to be strict when it only had to describe silence *between
 * phrases*; now that it is the app's claim that the room is EMPTY, it should be
 * slow and sure, because the cost of being wrong is a full-screen interruption of
 * whatever the player was quietly doing. Nothing is over-counted by the wait: the
 * billing grace below still stops the clock 30 seconds after the last sign of
 * work, so these minutes are unbilled either way — the only thing that moves is
 * when the app says so out loud.
 */
export const AWAY_AFTER_MS = 180_000;
/** Cap accrual per tick so a coalesced/throttled timer can't bank a big jump. */
const MAX_TICK_MS = 2_000;

/** What one second of a session is, once both questions have been asked. */
export type StudioTick =
  /** Nobody is here — raise (or keep) the full-screen break and its countdown. */
  | { kind: "away" }
  /** Nobody has been here for the whole break limit — or the app itself was not
   *  watching for that long — and the session is AMBIENT: one a graded run
   *  started, with no takeover to count down on. Close it, quietly
   *  (useStudioSession.expireAmbient). */
  | { kind: "expired" }
  /** A break the player chose: held until they tap Resume, whatever is heard. */
  | { kind: "manual" }
  /** The clock is stopped and nothing has changed that — no time to bank. */
  | { kind: "paused" }
  /** Time to book: `billedMs` as practice, the rest of the tick as idle.
   *  `endBreak` when work resumed and an automatic break should end with it. */
  | { kind: "count"; billedMs: number; idleMs: number; endBreak: boolean };

export interface StudioTickInput {
  /** What the screen on show is for (studio/studioScreens). */
  screenKind: StudioScreenKind;
  /** The detector has already decided nobody is here (the takeover is up). */
  absent: boolean;
  /** Ms since the detector decided that (0 while it has not). Wall time, so it
   *  spans a stretch spent in the background. */
  absentMs: number;
  /** An ambient session — started by a graded run, never shown the studio chrome. */
  ambient: boolean;
  /** Wall ms since the previous tick was judged: about a second while the app is
   *  on screen, and after a stretch in the background — the phone asleep, another
   *  app in front; no tick runs while the document is hidden — the whole stretch. */
  unwatchedMs: number;
  onBreak: boolean;
  breakManual: boolean;
  /** Ms since ANY sign of the player: a tone, a touch, or the app playing back. */
  activityMs: number;
  /** Ms since a tone at the microphone, on its own. */
  soundMs: number;
  /** Length of the tick being judged. */
  dtMs: number;
}

/**
 * The whole rule, as one pure function — the two questions in the file header,
 * asked in order. It is pure so that the rule can be read and tested as a table
 * rather than inferred from what a running app happened to do, which is how the
 * old version's worst behaviour survived unnoticed for so long.
 */
export function studioTick({
  screenKind,
  absent,
  absentMs,
  ambient,
  unwatchedMs,
  onBreak,
  breakManual,
  activityMs,
  soundMs,
  dtMs,
}: StudioTickInput): StudioTick {
  // 0. Has an ambient session already ended? A deliberate session that stays
  //    empty is closed by the takeover's countdown, five minutes after the room
  //    was called empty. An ambient one has no takeover — the player never opted
  //    into the chrome, and a full-screen countdown they were not shown would be
  //    an ambush — so nothing closed it at all: it sat open across the night and
  //    the next day's practice, and was posted to the student model as one visit
  //    when the player finally opened the room and left. Same clock, same limit,
  //    no screen: once the room has been empty for the whole break limit the
  //    session ends where a deliberate one would have, just without the report.
  //
  //    Two ways the room can have been empty that long, and neither is asked
  //    after the presence question below, because presence is what hid them. The
  //    detector called the room empty and the break limit has since run out —
  //    `absentMs` is wall time, so it counts a stretch spent in the background.
  //    Or the app was not watching at all: no tick runs while the phone sleeps or
  //    another app is in front, and coming back marks presence (activitySignal),
  //    so that a deliberate session is not met by a takeover it could not have
  //    prevented. That mark says the player is back; it says nothing about the
  //    hours before it — and under normal daily use (a graded run, the phone
  //    locked within a minute or two, the app opened again the next evening) it
  //    was the only thing this rule ever saw, so the session never ended at all.
  //    A stretch the app missed that is longer than the away threshold and the
  //    break limit together is a room that was called empty and a countdown that
  //    ran out, had the app been there to see it.
  if (ambient) {
    const emptied = absent && absentMs >= BREAK_LIMIT_MS;
    const unwatched = unwatchedMs >= AWAY_AFTER_MS + BREAK_LIMIT_MS;
    if (emptied || unwatched) return { kind: "expired" };
  }

  // 1. Is anyone here? Sound, touch or playback — any one of them will do.
  if (activityMs > AWAY_AFTER_MS) return { kind: "away" };
  if (breakManual) return { kind: "manual" };

  // 2. Is this second practice? A practice screen counts any sign of the player;
  //    a browse or away screen counts only a tone, because scrolling a list of
  //    pieces is not practice however busy the scrolling is.
  //
  //    While the takeover is up (`absent`) the same restriction applies for a
  //    different reason: it is a full-screen dialog, so a touch is a touch on IT.
  //    Only a tone — the promise the pill makes under a reader, "play to resume" —
  //    or its own Resume button can take it back down.
  const stopped = screenKind !== "practice" || absent;
  const sinceWork = stopped ? soundMs : activityMs;
  const elapsed = Math.min(dtMs, MAX_TICK_MS);
  const billedMs = billableMs(sinceWork, elapsed);
  // The clock is stopped and nothing has been heard since. Leave it that way —
  // the browse bar or the break screen is up saying exactly that — and book
  // nothing: this time is already banked as break time.
  if (stopped && billedMs <= 0) return { kind: "paused" };
  return { kind: "count", billedMs, idleMs: elapsed - billedMs, endBreak: onBreak && billedMs > 0 };
}

/**
 * What one tick needs of the session store.
 *
 * Narrow on purpose: the dispatch below is the half of the clock that used to be
 * unreachable from a test, because it lived inside the interval closure of a hook
 * with no React tree to mount it in. Reduced to these five calls it can be driven
 * straight from a test against the real store.
 */
export interface StudioTickStore {
  setAbsent: (absent: boolean) => void;
  expireAmbient: () => void;
  beginAutoBreak: () => void;
  endAutoBreak: () => void;
  accrue: (ms: number, idleMs?: number) => void;
  setHolding: (holding: boolean) => void;
}

/** Apply one second's verdict to the session store. */
export function applyStudioTick(store: StudioTickStore, verdict: StudioTick): void {
  // A break the player chose holds until they tap Resume — no accrual, and
  // playing again does not end it behind the break screen.
  if (verdict.kind === "manual") return;
  if (verdict.kind === "away") {
    store.setAbsent(true);
    return;
  }
  if (verdict.kind === "expired") {
    store.expireAmbient();
    return;
  }
  if (verdict.kind === "paused") {
    // The clock is stopped and nothing has been heard since. This used to return
    // here having done nothing at all, which broke the two things that follow.
    //
    // The bar has to SAY so. `holding` kept whatever the last counting tick wrote,
    // so the one sequence where the clock stops without a break — play a few bars
    // on a browse screen, which ends the automatic break, then go quiet and carry
    // on scrolling — left the browse bar showing a live dot and "Counting — we can
    // hear you playing" for as long as the search took. That is precisely the
    // regression `holding` was added to prevent.
    //
    // And the quiet has to be banked. With no break clock open those minutes were
    // in no total at all: "On breaks today" undercounted them, and they fell out
    // of the focus score's denominator (active + break + idle), so the score went
    // UP for time spent not practising. Re-opening the automatic break that the
    // last note ended puts them back where walking onto the screen had put them.
    store.setHolding(true);
    store.beginAutoBreak();
    return;
  }
  // Working again ends an automatic break: the promise the studio pill makes
  // under a reader, and how a browse pause ends when you start playing.
  if (verdict.endBreak) store.endAutoBreak();
  // Quiet the grace window doesn't reach is still session time — it just
  // isn't practice. Book it as idle so the focus score can tell "played for
  // an hour" from "stood in the studio for an hour", which it could not do
  // if the minutes simply vanished from every total.
  store.accrue(verdict.billedMs, verdict.idleMs);
  // Say so where the player can see it. Nothing takes the screen over — this
  // is a page turn, not a walk-away, and one note ends it — but a clock that
  // has quietly stopped must not look like a clock that is running.
  store.setHolding(verdict.billedMs <= 0);
}

export function useStudioTicker(): void {
  // Only re-subscribe when the session opens or closes, not on every field change.
  const active = useStudioSession((s) => s.session !== null);

  useEffect(() => {
    if (!active) return;
    // Seed both signals so the clock runs through the grace window right after
    // entering — "the studio counts while it's open", even before the first note,
    // and a session opened on a phone nobody has touched since is not "away".
    markPlaying();
    markPresence();
    let last = performance.now();
    // When the previous tick was JUDGED — not merely fired — so that a stretch
    // spent hidden (below) reads as one stretch to the next tick that is. Wall
    // clock, unlike `last`: performance.now() need not advance while the phone
    // sleeps, and the stretch this measures is exactly the one spent asleep.
    let lastJudged = Date.now();

    const tick = () => {
      const store = useStudioSession.getState();
      if (!store.session) return;
      const now = performance.now();
      const dt = now - last;
      last = now;
      // Never count time while the app is in the background. Don't flush here: flush()
      // forces a localStorage write past the 10s throttle, and the visibilitychange
      // listener below already flushes once on hide — so this just wrote every tick.
      if (typeof document !== "undefined" && document.hidden) return;
      const wall = Date.now();
      const unwatchedMs = Math.max(0, wall - lastJudged);
      lastJudged = wall;

      const verdict = studioTick({
        screenKind: store.screenKind,
        absent: store.absent,
        absentMs: store.absentSince == null ? 0 : Math.max(0, wall - store.absentSince),
        ambient: store.session.origin === "ambient",
        unwatchedMs,
        onBreak: store.onBreak,
        breakManual: store.breakManual,
        activityMs: msSinceActivity(now),
        soundMs: msSincePlaying(now),
        dtMs: dt,
      });
      applyStudioTick(store, verdict);
    };

    const id = window.setInterval(tick, TICK_MS);
    const onVisibility = () => useStudioSession.getState().flush();
    document.addEventListener?.("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(id);
      document.removeEventListener?.("visibilitychange", onVisibility);
      useStudioSession.getState().flush();
    };
  }, [active]);
}
