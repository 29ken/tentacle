/**
 * Studio session + practice-time store (Zustand).
 *
 * Two halves:
 *   • the durable time totals (per-day buckets + lifetime, for practice and for
 *     breaks alike) — PERSISTED to localStorage, same guarded pattern as
 *     useHistory/useDailyProgress; and
 *   • the live session ({ startedAt, visibility } + onBreak) — runtime only, NOT
 *     persisted, so a killed app doesn't relaunch with a phantom "open" studio.
 *
 * The session must outlive the StudioView component (opening a tool unmounts the
 * karaoke tab — see App.tsx), so it lives here in the store, not in component
 * state. useStudioTicker drives accrual + break detection at the app root.
 *
 * On leave, the finished session's active time (and which tools were used) is
 * posted to the server-side student model — leave() is the single choke point,
 * so the wiring lives here rather than in call sites.
 */
import { create } from "zustand";
import { recordStudioSession, type StudioTimelineEvent } from "../api/student.ts";
import { markPlaying, resetPlaying } from "../audio/playingSignal.ts";
import type { StudioScreenKind } from "../studio/studioScreens.ts";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";
import {
  resetStudioListener,
  setStudioListenerActiveMs,
  takeStudioObservation,
} from "./studioListener.ts";
import {
  clearStudioMirror,
  readStudioMirror,
  renameStudioMirror,
  writeStudioMirror,
} from "./studioMirror.ts";
import {
  addMs,
  BREAK_LIMIT_MS,
  emptyTotals,
  maxMergeTotals,
  pruneDaily,
  restoreTotals,
  STUDIO_VERSION,
  todayMs,
  type StudioTotals,
  type StudioVisibility,
} from "./studioTime.ts";
import { useSyncStatus } from "./syncStatus.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useStudioPrefs } from "./useStudioPrefs.ts";

const KEY = "tentacle.studio.v1";

/** What a finished session leaves behind for the summary screen. Captured at
 *  leave() because the session state itself is cleared in the same breath. */
export interface StudioLeaveSummary {
  /** ISO wall-clock start of the session that just ended. */
  startedAt: string;
  /** Practice time accrued in THIS session — breaks and background excluded. */
  sessionMs: number;
  /** Everything practised today, this session included (the daily bucket). */
  todayMs: number;
  /** Wall time spent on breaks during this session. */
  breakMs: number;
  /** Door to door — the span the timeline is laid out against. */
  wallMs: number;
  tools: string[];
  events: StudioTimelineEvent[];
  /** Who ended it — the summary explains itself when the studio did. */
  endedBy: StudioLeaveReason;
}

/** Why a session ended: the player walked out, or their break ran out and the
 *  studio closed it for them (BREAK_LIMIT_MS — see BreakScreen). */
export type StudioLeaveReason = "left" | "break-limit";

/** How a session began: "studio" = the player opened the door themselves;
 *  "ambient" = auto-started in the background by a graded run (ensureAmbient). */
export type StudioOrigin = "studio" | "ambient";

export interface StudioSession {
  /** ISO wall-clock start (for display); accrual itself uses monotonic ticks. */
  startedAt: string;
  visibility: StudioVisibility;
  origin: StudioOrigin;
}

interface Persisted {
  version: number;
  totals: StudioTotals;
  /** Break time, in the same day buckets. Written since the break screen began
   *  reporting the day's break total; absent in older blobs, which read empty. */
  breakTotals?: StudioTotals;
}

/** Both halves of the stored blob — practice time, and time on breaks. */
interface StoredTime {
  totals: StudioTotals;
  breakTotals: StudioTotals;
}

function emptyStored(): StoredTime {
  return { totals: emptyTotals(), breakTotals: emptyTotals() };
}

/** Coerce one persisted totals object; anything malformed reads as empty. */
function readTotals(value: StudioTotals | undefined): StudioTotals {
  const daily = value?.daily;
  const lifetimeMs = value?.lifetimeMs;
  if (!daily || typeof daily !== "object" || typeof lifetimeMs !== "number") return emptyTotals();
  // Drop any non-numeric day entries defensively.
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(daily)) if (typeof v === "number" && v >= 0) clean[k] = v;
  return pruneDaily({ daily: clean, lifetimeMs });
}

function parseStored(raw: string | null): StoredTime {
  try {
    if (!raw) return emptyStored();
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    return { totals: readTotals(parsed?.totals), breakTotals: readTotals(parsed?.breakTotals) };
  } catch {
    return emptyStored();
  }
}

function loadStored(): StoredTime {
  if (!canStore()) return emptyStored();
  try {
    return parseStored(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return emptyStored();
  }
}

// Throttle disk writes: the ticker accrues every second, but a tiny JSON blob
// need not hit storage that often. Flush at most every 10s, and force a flush on
// the events that matter (leaving the studio, app backgrounding, a break ending).
let lastPersist = 0;
/** The durable mirror is a native file write, so it goes at a slower beat than
 *  localStorage — a hard kill mid-session can then cost at most this much. Every
 *  forced flush (backgrounding, leaving, a banked break) writes it regardless,
 *  and backgrounding is what precedes a swipe-out. */
const MIRROR_EVERY_MS = 60_000;
let lastMirror = 0;
function persistTotals(stored: StoredTime, force = false): void {
  const now = Date.now();
  // Durable first, and independently of localStorage: the whole point is that it
  // outlives storage the WebView is free to drop (see studioMirror), and it must
  // still be written on a device where localStorage is full or switched off.
  if (force || now - lastMirror >= MIRROR_EVERY_MS) {
    lastMirror = now;
    writeStudioMirror(stored);
  }
  if (!canStore()) return;
  if (!force && now - lastPersist < 10_000) return;
  lastPersist = now;
  try {
    const payload: Persisted = { version: STUDIO_VERSION, ...stored };
    localStorage.setItem(scopedKey(KEY), JSON.stringify(payload));
  } catch {
    /* over quota / disabled — keep the in-memory totals */
  }
}

/**
 * Fold the durable copy back in after a boot (and after a scope switch).
 *
 * MAX-merged, exactly like the account restore: the mirror is a snapshot of the
 * same buckets, so the larger of the two wins per day, a repeat is a no-op, and
 * a mirror that is a minute behind can never shrink what the device already has.
 * Nothing is awaited by the studio — the clock paints from localStorage first and
 * corrects itself the moment the file lands.
 */
export async function hydrateFromMirror(): Promise<void> {
  // Whose mirror this read is FOR, captured before the await.
  //
  // readStudioMirror resolves the file path from the scope at call time, and
  // everything below resolves it again — persistTotals writes scopedKey(KEY) and
  // a mirror file, both named after whoever the scope points at THEN. So a scope
  // switch landing inside the bridge read would max-merge one scope's day buckets
  // into the other's totals, persist them under the new owner's name, and let
  // useStudioStatsSync push them to that account's weekly leaderboard as their
  // practice. Boot is where the two can cross: this runs at module load under
  // whatever scope localStorage resolved (anonymous, when iOS evicted the profile
  // key), while useCommunityAuth.hydrate is a few Keychain reads away from
  // re-pointing the scope at the account it restored.
  const owner = accountScope.owner();
  const mirror = await readStudioMirror();
  if (!mirror) return;
  // The scope moved while the file was in flight: this read belongs to a scope
  // that is no longer the one we would write back to, so it is not ours to apply.
  // reload() has already started the incoming scope's own hydrate.
  if (accountScope.owner() !== owner) return;
  // Read state AFTER the await: a session may have accrued while the file loaded.
  const cur = useStudioSession.getState();
  const totals = maxMergeTotals(cur.totals, mirror.totals);
  const breakTotals = maxMergeTotals(cur.breakTotals, mirror.breakTotals);
  if (totals === cur.totals && breakTotals === cur.breakTotals) return;
  persistTotals({ totals, breakTotals }, true);
  useStudioSession.setState({ totals, breakTotals });
}

/** Don't bother the student model with sub-minute studio visits. */
const MIN_RECORD_MS = 60_000;
/** Below this much practice, *walking out* is silent — a mis-tap in and straight
 *  back out doesn't deserve a full-screen report. A session the studio closed on
 *  an expired break always reports, however little was played: something the
 *  player didn't ask for happened, and the report is how they hear about it. */
const MIN_SUMMARY_MS = 10_000;
/** Journal cap: keeps the leave() payload bounded on marathon sessions. */
const MAX_TIMELINE_EVENTS = 500;

/**
 * Snapshot the session that is ending. Called from leave() *before* the reset,
 * so it reads the live counters; returns null for a visit too short to report.
 * `breakMs` comes in already banked (a break still running at the door counts).
 */
function buildSummary(
  s: StudioState,
  session: StudioSession,
  breakMs: number,
  endedBy: StudioLeaveReason,
): StudioLeaveSummary | null {
  if (s.sessionMs < MIN_SUMMARY_MS && endedBy !== "break-limit") return null;
  const started = Date.parse(session.startedAt);
  const wall = Number.isFinite(started) ? Math.max(0, Date.now() - started) : 0;
  return {
    startedAt: session.startedAt,
    sessionMs: s.sessionMs,
    todayMs: todayMs(s.totals),
    breakMs,
    // Wall time normally exceeds practice + breaks (backgrounded time counts for
    // neither); the floor just keeps the timeline from being shorter than its rows.
    wallMs: Math.max(wall, s.sessionMs + breakMs),
    tools: s.sessionTools,
    events: s.sessionEvents,
    endedBy,
  };
}

interface StudioState {
  session: StudioSession | null;
  /** True while the practice clock is paused — the idle detector tripped (see
   *  useStudioTicker), the player took a break themselves, or they walked onto a
   *  browse screen. The full-screen BreakScreen is up for the first two; a browse
   *  pause shows the slim bar instead (see `browsing`). */
  onBreak: boolean;
  /** The break was the player's choice, not the idle detector's. A manual break
   *  outranks the detector: it holds until resume(), so playing a stray note
   *  doesn't silently restart the clock behind the break screen. */
  breakManual: boolean;
  /**
   * The session is parked on a screen you use to *find* something to practise —
   * today's set, or the Library reached from the studio — rather than one you
   * play on. Browsing is not practice, so the clock stops the moment such a
   * screen opens (not 60s later, which used to bill a minute of searching as
   * practice). It is a distinct pause from an idle break in two ways:
   *
   *   • it never raises the full-screen BreakScreen — a takeover would wipe out
   *     the search you came here to do. The slim StudioBrowseBar says so instead,
   *     and stays on screen the whole time, so "am I being timed?" is never a
   *     guess (it used to be invisible: pushed screens rendered no studio chrome
   *     at all, so the clock stopped silently mid-search);
   *   • it does NOT release the mic. The loudness monitor keeps listening, so if
   *     you start playing while the picker is up the clock resumes on its own —
   *     an idle break can only be cleared by tapping Resume, which is right when
   *     you have walked away and wrong when you are standing here playing.
   */
  browsing: boolean;
  /**
   * What the screen on show is FOR (see studio/studioScreens): a screen you
   * practise on, one you browse for music on, or one that has nothing to do with
   * practising. It decides what may count as practice HERE — sound, a take
   * playing back and a hand on the screen all count on a practice screen; only
   * sound counts anywhere else, because scrolling a list of pieces or reading
   * Settings is not practice however busy it looks.
   */
  screenKind: StudioScreenKind;
  /**
   * The detector's verdict that nobody is here: no sound, no touch, and no
   * playback for AWAY_AFTER_MS (see useStudioTicker). This — not silence — is
   * what raises the full-screen break and starts the countdown that closes the
   * session, because silence on its own was never evidence of absence: it is what
   * listening back to your own take sounds like.
   */
  absent: boolean;
  /** Date.now() when absence was detected — the break screen counts its five
   *  minutes down from here. Null whenever somebody is demonstrably present. */
  absentSince: number | null;
  /** Date.now() when the current break began — whatever kind of break it is, and
   *  therefore what the break's banked wall time is measured from. Null whenever
   *  the clock is running. */
  breakSince: number | null;
  totals: StudioTotals;
  /** Wall time spent on breaks, in the same per-day buckets as `totals` and
   *  persisted beside them: "how long have I been on breaks today" is a question
   *  about the day, not about the session that happens to be open. Banked as
   *  each break ends, so a running break is added on top for display. */
  breakTotals: StudioTotals;
  /** What the player is practising right now ("" in the lobby) — reported to
   *  anyone watching a public/friends studio (see useStudioPresence). */
  activeTool: string;
  /** Active ms accrued in the CURRENT session (runtime only, resets on enter).
   *  Feeds the student model on leave; the daily buckets stay the display truth. */
  sessionMs: number;
  /**
   * The clock is open but not counting *right now*: quiet for longer than the
   * billing grace, yet not long enough to be a break. The player is mid-session
   * and one note resumes it, so nothing takes the screen over — but the clock
   * has to LOOK stopped, because a frozen number with no explanation reads as a
   * bug. (Before the grace and the break threshold were separated they were the
   * same moment, and the break screen was the whole explanation.)
   *
   * Meaningless while `onBreak`, which is a bigger claim and wins in the UI.
   */
  holding: boolean;
  /** Quiet ms this session that were neither billed as practice nor spent on a
   *  break — the stretches past the billing grace but short of the break
   *  threshold (see useStudioTicker). Nothing displays this on its own; it is
   *  the denominator that keeps the focus score's "share of the session spent
   *  playing" honest, which would otherwise *rise* as the clock got stricter. */
  sessionIdleMs: number;
  /** Tools opened this session, first-use order — capture-time context for the
   *  student model (what kind of practice filled those minutes). */
  sessionTools: string[];
  /** Passive session journal — tool changes and break transitions, stamped in
   *  wall and active time. This is "Tentacle remembering the session", not
   *  judging it: no audio, no scores, just what happened when. Sent to the
   *  student model on leave so behavior analysis can see inside sessions. */
  sessionEvents: StudioTimelineEvent[];
  /** Wall ms spent on breaks so far this session — banked when each break ends,
   *  so the running break is added separately (see leave). */
  sessionBreakMs: number;
  /** The session that just ended, held so the summary screen can report it.
   *  Null whenever there is nothing to show. */
  summary: StudioLeaveSummary | null;

  /** Open the studio and start a practice session. */
  enter: (visibility?: StudioVisibility) => void;
  /**
   * A graded run began outside the studio: quietly start a background
   * ("ambient") session so the take counts toward the practice clock without a
   * trip through the studio door. No-op while any session is open, and when
   * "Automatic practice sessions" is switched off (useStudioPrefs.autoSession).
   * Ambient sessions track time like any other but keep the studio chrome
   * away — no break screen, no practice lock — until adopt().
   */
  ensureAmbient: () => void;
  /** The player walked into the studio room: an ambient session becomes a
   *  deliberate one (break screen + practice lock apply from here on). */
  adopt: () => void;
  setActiveTool: (tool: string) => void;
  /** Close the studio; flushes totals to disk and raises the summary. Pass
   *  "break-limit" when the studio closed itself on an expired break. */
  leave: (reason?: StudioLeaveReason) => void;
  /**
   * The room has stayed empty for the whole break limit — or the app was not
   * watching for that long, the phone asleep with the session open — with an
   * AMBIENT session open (useStudioTicker): close it the way the countdown closes
   * a deliberate one, but quietly — no summary. The player never opted into the studio chrome,
   * so there is no takeover to count down on and no report to hand them; there
   * is just a session that ended when they walked away, which is what the student
   * model should be told rather than one visit spanning until they next open the
   * room. No-op for a deliberate session, whose countdown is on screen.
   */
  expireAmbient: () => void;
  /** Dismiss the summary screen (its "Done"). */
  dismissSummary: () => void;
  setVisibility: (v: StudioVisibility) => void;
  /** Idle detector only (useStudioTicker) — starts/ends an *automatic* break.
   *  Thin wrapper over setAbsent/resume, kept because "the detector says the
   *  clock should be stopped" is still how the ticker thinks. */
  setBreak: (b: boolean) => void;
  /** The presence detector's verdict (useStudioTicker): nobody has made a sound,
   *  touched the screen or played anything back for long enough to call it
   *  leaving. Raises the full-screen break; only resume() takes it back. */
  setAbsent: (b: boolean) => void;
  /** Playing again ends an automatic break — the promise the studio pill makes
   *  under a reader ("Paused — play to resume"). A break the player chose is
   *  untouched: that one only ends at resume(). */
  endAutoBreak: () => void;
  /**
   * The other half: the clock has gone quiet again past the billing grace on a
   * screen nobody practises on, so the break the last note ended re-opens.
   *
   * Only the ticker calls this, and only where walking onto the screen had
   * already raised a break — so this is the pause resuming, not a new claim about
   * the player. It makes no claim of absence either (`absent` decides that, and
   * raises the takeover), which is why it is not setAbsent: someone scrolling the
   * piece list is demonstrably here. A no-op while any break is already running,
   * so the break's own clock keeps running from when the break began.
   */
  beginAutoBreak: () => void;
  /** App routing only: the session moved onto a screen of this kind. A browse or
   *  away screen stops the clock at once and shows the slim bar; a practice
   *  screen starts it again (unless the player is on a break they chose). */
  setScreen: (kind: StudioScreenKind) => void;
  /** App routing only: the session moved onto (or off) a browse screen. Kept for
   *  callers that only know the old yes/no question; setScreen says more. */
  setBrowsing: (b: boolean) => void;
  /** The player stepped away on purpose; the clock holds until resume(). */
  startBreak: () => void;
  /** End the break and start counting again (the break screen's button). */
  resume: () => void;
  /** Add practiced time to today's bucket + lifetime (throttled persist).
   *  `idleMs` is the same tick's unbilled quiet, tallied but never banked. */
  accrue: (ms: number, idleMs?: number) => void;
  /** The ticker's verdict on whether this second counted (see `holding`). */
  setHolding: (b: boolean) => void;
  /** Fold the account's mirrored practice time in (see useStudioStatsSync).
   *  MAX-merged, so it only ever adds and a repeat restore is a no-op. */
  restoreFromAccount: (minutes: Record<string, number>, lifetimeMinutes: number) => void;
  /** Force-write totals to disk now (e.g. on app background). */
  flush: () => void;
}

/** Every per-session field at rest — what "no session is open" looks like. A
 *  session begins from here (begin() lays the new session on top), ends here
 *  (leave()), and is discarded to here when the account it belongs to walks
 *  away (the scope hook at the foot of this file). */
function idleSession(): Pick<
  StudioState,
  | "session"
  | "onBreak"
  | "holding"
  | "breakManual"
  | "browsing"
  | "screenKind"
  | "absent"
  | "absentSince"
  | "breakSince"
  | "activeTool"
  | "sessionMs"
  | "sessionIdleMs"
  | "sessionTools"
  | "sessionEvents"
  | "sessionBreakMs"
> {
  return {
    session: null,
    onBreak: false,
    holding: false,
    breakManual: false,
    browsing: false,
    screenKind: "practice",
    absent: false,
    absentSince: null,
    breakSince: null,
    activeTool: "",
    sessionMs: 0,
    sessionIdleMs: 0,
    sessionTools: [],
    sessionEvents: [],
    sessionBreakMs: 0,
  };
}

export const useStudioSession = create<StudioState>((set, get) => {
  /** Append a journal event stamped with the current wall/active clocks. */
  const journal = (
    s: Pick<StudioState, "session" | "sessionMs" | "sessionEvents">,
    kind: StudioTimelineEvent["kind"],
    detail?: string,
  ): StudioTimelineEvent[] => {
    if (!s.session) return s.sessionEvents;
    const ev: StudioTimelineEvent = {
      at_ms: Math.max(0, Date.now() - Date.parse(s.session.startedAt)),
      active_ms: Math.round(s.sessionMs),
      kind,
    };
    if (detail) ev.detail = detail;
    const next = [...s.sessionEvents, ev];
    return next.length > MAX_TIMELINE_EVENTS ? next.slice(-MAX_TIMELINE_EVENTS) : next;
  };

  /** Bank the running break's wall time — call whenever a break ends. It lands
   *  in two places: this session's tally (for the summary) and today's bucket
   *  (which outlives the session). Both are unchanged when no break is running.
   *
   *  Capped at BREAK_LIMIT_MS, because that is how long a break IS everywhere the
   *  studio shows one — the countdown closes the session at five minutes. Anything
   *  past that is not a break, it is a phone left on a table: uncapped, a pause the
   *  break screen deliberately never appears for (parked on the picker, or any
   *  pause in an ambient session) came back the next morning reading "On breaks
   *  today 9:41:12", stamped on the day it ENDED. */
  const bankBreak = (
    s: Pick<StudioState, "breakSince" | "sessionBreakMs" | "breakTotals">,
    capMs = BREAK_LIMIT_MS,
  ): Pick<StudioState, "sessionBreakMs" | "breakTotals"> => {
    if (s.breakSince == null) return { sessionBreakMs: s.sessionBreakMs, breakTotals: s.breakTotals };
    const ms = Math.min(Math.max(0, Date.now() - s.breakSince), capMs);
    return { sessionBreakMs: s.sessionBreakMs + ms, breakTotals: addMs(s.breakTotals, ms) };
  };

  /** Force today's break bucket to disk when a break just added to it — the 10s
   *  accrual throttle would otherwise lose it if the app dies before the next
   *  tick, and this runs at most once per break rather than once per second. */
  const persistBankedBreak = (before: StudioTotals): void => {
    const { totals, breakTotals } = get();
    if (breakTotals !== before) persistTotals({ totals, breakTotals }, true);
  };

  /** Reset every per-session field and open a fresh session. */
  const begin = (visibility: StudioVisibility, origin: StudioOrigin) => {
    resetStudioListener(); // passive observation starts with the session
    set({
      ...idleSession(),
      session: { startedAt: new Date().toISOString(), visibility, origin },
      summary: null, // a new session clears the last one's report
    });
  };

  /**
   * End the open session: bank the running break, flush the totals, post the
   * visit to the student model and reset to idle. `quiet` skips the summary — an
   * ambient session the ticker closes on an empty room (expireAmbient) was never
   * shown a countdown, and should not be handed a report on a visit it did not
   * know it was making.
   */
  const close = (endedBy: StudioLeaveReason, quiet: boolean): void => {
    const state = get();
    const { session, sessionMs, sessionTools, sessionEvents, totals } = state;
    // A break still running at the door still happened: bank it before the
    // reset, so it reaches both the summary and today's break bucket — at the
    // limit, never past it (see bankBreak), so a phone that slept through the
    // break does not book the whole night as break time.
    const { sessionBreakMs, breakTotals } = bankBreak(state);
    persistTotals({ totals, breakTotals }, true);
    // Always collect (and thereby stop) the passive listener, even for
    // sessions too short to post — it must not keep observing after leave.
    const observation = takeStudioObservation();
    // Fold the finished session into the server-side student model. Best-effort
    // (signed-out / offline are silent no-ops). If the app is killed instead of
    // leaving, this session is not posted — the local buckets still have it.
    if (session && sessionMs >= MIN_RECORD_MS) {
      void recordStudioSession({
        startedAt: session.startedAt,
        durationMinutes: Math.round(sessionMs / 6_000) / 10,
        tools: sessionTools,
        timeline: sessionEvents,
        ...(observation != null ? { observation } : {}),
      });
    }
    set({
      ...idleSession(),
      breakTotals,
      summary: session && !quiet ? buildSummary(state, session, sessionBreakMs, endedBy) : null,
    });
  };

  return {
    ...idleSession(),
    ...loadStored(),
    summary: null,

    enter: (visibility = "private") => begin(visibility, "studio"),

    ensureAmbient: () => {
      if (get().session) return; // already practising — nothing to start
      if (!useStudioPrefs.getState().autoSession) return; // switched off in Settings
      begin("private", "ambient");
    },

    adopt: () =>
      set((s) =>
        s.session && s.session.origin === "ambient"
          ? { session: { ...s.session, origin: "studio" } }
          : s,
      ),

    setActiveTool: (activeTool) =>
      set((s) => {
        if (s.activeTool === activeTool) return s;
        const sessionTools =
          activeTool && s.session && !s.sessionTools.includes(activeTool)
            ? [...s.sessionTools, activeTool]
            : s.sessionTools;
        // Both directions are journaled: without the return leg, a long stretch
        // back in the lobby would read as more time in the tool you just closed.
        const sessionEvents = activeTool
          ? journal(s, "tool", activeTool)
          : journal(s, "lobby");
        return { activeTool, sessionTools, sessionEvents };
      }),

    leave: (reason) =>
      // Anything but the explicit reason is a plain walk-out — leave() is also
      // wired straight to buttons, so treat an unexpected argument as "left".
      close(reason === "break-limit" ? "break-limit" : "left", false),

    expireAmbient: () => {
      const s = get().session;
      if (!s || s.origin !== "ambient") return;
      close("break-limit", true);
    },

    dismissSummary: () => set({ summary: null }),

    setVisibility: (visibility) =>
      set((s) => (s.session ? { session: { ...s.session, visibility } } : s)),

    setBreak: (onBreak) => (onBreak ? get().setAbsent(true) : get().endAutoBreak()),

    setAbsent: (absent) => {
      set((s) => {
        if (!s.session) return s;
        if (!absent) {
          // Presence never ENDS a break by itself — the takeover is dismissed by
          // its own Resume button, and it is a full-screen dialog, so a tap
          // anywhere on the screen is a tap on IT. What ends an automatic break is
          // playing (endAutoBreak, from the ticker): a claim about practising,
          // not about being in the room. Clearing the flag while the break stands
          // would only hide the takeover and leave the clock stopped with nothing
          // on screen to say so.
          return s.absent && !s.onBreak ? { absent: false, absentSince: null } : s;
        }
        if (s.absent) return s;
        // Already paused for another reason (browsing, or a break they chose)?
        // Keep that break's clock — its wall time is still break time — and just
        // record that the room has now gone empty. The countdown to closing the
        // session runs from HERE, not from the pause: someone who has been
        // reading the piece list for ten minutes has not been away for ten.
        const started = { absent: true, absentSince: Date.now() };
        if (s.onBreak) return started;
        return {
          ...started,
          onBreak: true,
          breakManual: false,
          breakSince: Date.now(),
          sessionEvents: journal(s, "break_start"),
        };
      });
    },

    endAutoBreak: () => {
      const before = get().breakTotals;
      set((s) => {
        // A chosen break outranks the detector — only resume() ends one, so a
        // note played while the break screen is up can't restart the clock.
        if (!s.onBreak || s.breakManual) return s;
        return {
          onBreak: false,
          absent: false,
          absentSince: null,
          breakSince: null,
          ...bankBreak(s),
          sessionEvents: journal(s, "break_end"),
        };
      });
      persistBankedBreak(before);
    },

    beginAutoBreak: () =>
      set((s) => {
        if (!s.session || s.onBreak) return s;
        return {
          onBreak: true,
          breakManual: false,
          breakSince: Date.now(),
          // Same detail setScreen journals for the same screen, so the focus
          // score weighs one browse pause the same however it was entered.
          sessionEvents: journal(
            s,
            "break_start",
            s.screenKind === "browse" ? "browsing" : s.screenKind,
          ),
        };
      }),

    setScreen: (kind) => {
      const before = get().breakTotals;
      set((s) => {
        if (!s.session || s.screenKind === kind) return s;
        const browsing = kind !== "practice";
        if (browsing) {
          // Stop the clock as the screen opens, not a minute into the search.
          // Clearing the activity signal is what makes it immediate: the ticker
          // reads "silent since forever", so only sound heard from HERE ON — via
          // the loudness monitor, which stays open through a browse pause — can
          // start it again.
          resetPlaying();
          // Already paused (absent, or the player's own break): keep that break's
          // clock and reason, just note where we are now.
          if (s.onBreak) return { screenKind: kind, browsing };
          return {
            screenKind: kind,
            browsing,
            onBreak: true,
            breakManual: false,
            breakSince: Date.now(),
            // The journal keeps the two apart, because the focus score does:
            // stepping out to find music is a context switch, and stepping out to
            // read Settings is a different one (see studio/studioStats). "browse"
            // is journaled under its old name — sessions already posted to the
            // student model call it that, and a rename would quietly split one
            // behaviour into two in every analysis of them.
            sessionEvents: journal(s, "break_start", kind === "browse" ? "browsing" : kind),
          };
        }
        // Back on a screen you play on. Re-seed the signal so the ticker doesn't
        // instantly re-break on the silence we just declared.
        markPlaying();
        // A break the player chose outlives the search — only Resume ends that.
        // So does an empty room: the takeover is up, and it is dismissed by its
        // own button rather than by the navigation that could not have happened.
        if (!s.onBreak || s.breakManual || s.absent) return { screenKind: kind, browsing };
        return {
          screenKind: kind,
          browsing,
          onBreak: false,
          holding: false,
          breakSince: null,
          ...bankBreak(s),
          sessionEvents: journal(s, "break_end"),
        };
      });
      persistBankedBreak(before);
    },

    setBrowsing: (browsing) => get().setScreen(browsing ? "browse" : "practice"),

    startBreak: () =>
      set((s) => {
        if (!s.session || (s.onBreak && s.breakManual)) return s;
        // Taking over an idle break keeps its clock: the player has been away
        // since the detector tripped, not since they pressed the button.
        return {
          onBreak: true,
          breakManual: true,
          breakSince: s.onBreak ? s.breakSince : Date.now(),
          sessionEvents: s.onBreak ? s.sessionEvents : journal(s, "break_start", "manual"),
        };
      }),

    resume: () => {
      // Re-seed the activity signal first: the ticker breaks on silence past
      // BREAK_AFTER_MS, so without this the next tick would immediately re-break
      // (nothing has fed the signal — the lobby mic monitor is released on break).
      markPlaying();
      const before = get().breakTotals;
      set((s) => {
        if (!s.onBreak) return s;
        return {
          onBreak: false,
          holding: false,
          breakManual: false,
          // "I'm back" — the one statement that can clear absence, and the reason
          // the detector is not allowed to clear it on a stray touch.
          absent: false,
          absentSince: null,
          breakSince: null,
          ...bankBreak(s),
          sessionEvents: journal(s, "break_end"),
        };
      });
      persistBankedBreak(before);
    },

    setHolding: (holding) => set((s) => (s.holding === holding ? s : { holding })),

    accrue: (ms, idleMs = 0) => {
      if (idleMs > 0) set((s) => ({ sessionIdleMs: s.sessionIdleMs + idleMs }));
      if (!(ms > 0)) return;
      const totals = addMs(get().totals, ms);
      persistTotals({ totals, breakTotals: get().breakTotals });
      const sessionMs = get().sessionMs + ms;
      setStudioListenerActiveMs(sessionMs); // keep the listener's fatigue clock in step
      set({ totals, sessionMs });
    },

    restoreFromAccount: (minutes, lifetimeMinutes) => {
      const cur = get().totals;
      // Anonymous minutes absorbed before this pull landed (see absorbedAhead)
      // are lifted out before the max-merge and added back after it: they are a
      // different device's afternoon as far as the mirror is concerned, and a
      // max on the day would have kept the phone's 30 and dropped the iPad's 20
      // that "Keep" had just promised to keep.
      const ahead = absorbedAhead;
      absorbedAhead = null;
      const base = ahead ? subtractTotals(cur, ahead) : cur;
      const restored = restoreTotals(base, minutes, lifetimeMinutes);
      const totals = ahead ? mergeTotals(restored, ahead) : restored;
      if (totals === cur) return;
      persistTotals({ totals, breakTotals: get().breakTotals }, true);
      set({ totals });
    },

    flush: () => persistTotals({ totals: get().totals, breakTotals: get().breakTotals }, true),
  };
});

/** Add one set of day buckets into another — both halves absorb the same way. */
function mergeTotals(cur: StudioTotals, anon: StudioTotals): StudioTotals {
  const daily = { ...cur.daily };
  for (const [day, ms] of Object.entries(anon.daily)) daily[day] = (daily[day] ?? 0) + ms;
  return pruneDaily({ daily, lifetimeMs: cur.lifetimeMs + anon.lifetimeMs });
}

/** The inverse of mergeTotals, for lifting an absorbed pile back out before a
 *  max-merge (never below zero: a bucket may have been pruned since). */
function subtractTotals(cur: StudioTotals, anon: StudioTotals): StudioTotals {
  const daily = { ...cur.daily };
  for (const [day, ms] of Object.entries(anon.daily)) {
    if (day in daily) daily[day] = Math.max(0, (daily[day] ?? 0) - ms);
  }
  return { daily, lifetimeMs: Math.max(0, cur.lifetimeMs - anon.lifetimeMs) };
}

/**
 * Anonymous minutes absorbed into the account BEFORE its mirror was pulled.
 *
 * switchTo(username) absorbs the anonymous pile synchronously — or on the "Keep"
 * tap — while the account's mirror arrives later and asynchronously, and the
 * restore MAX-merges per day on the assumption that the mirror already holds
 * this device's own pushes. Right after an absorb that is false: the pile was
 * never pushed under this account, and on a day the account had practised
 * elsewhere the max kept the mirror's number and dropped the pile — the twenty
 * minutes "Keep" had just promised, gone from the bucket, the purse, the roster
 * and the board. So an absorb that lands before the pull is remembered here,
 * and restoreFromAccount lifts it out, merges, and adds it back. The push to
 * the account waits for the pull for the same reason (useStudioStatsSync).
 *
 * In memory only: the absorbed minutes themselves are already persisted in the
 * account's buckets, so a process death here costs nothing new — the restore
 * then behaves as it did before this existed.
 */
let absorbedAhead: StudioTotals | null = null;

/** The restore channel the Studio's practised minutes come down (the pull in
 *  useStudioStatsSync). Named here rather than there because this store has to
 *  ask whether it has landed, and the sync is what imports the store. */
export const STUDIO_MINUTES_CHANNEL = "studio-minutes";

/** Whether the studio-minutes pull has already landed for the signed-in token
 *  — in which case an absorb sums onto restored buckets and nothing is owed. */
function pullLanded(): boolean {
  const token = useCommunityAuth.getState().token;
  return token !== null && useSyncStatus.getState().restored[STUDIO_MINUTES_CHANNEL] === token;
}

// The channel can land WITHOUT a restore (a server that predates the endpoint
// answers 404 and the sync marks the channel done); nothing will ever ask for
// the pile then, and a later pull under a fresh token must not add it twice.
useSyncStatus.subscribe((s) => {
  if (s.restored[STUDIO_MINUTES_CHANNEL] !== null) absorbedAhead = null;
});

function isEmpty(t: StudioTotals): boolean {
  return t.lifetimeMs <= 0 && Object.keys(t.daily).length === 0;
}

/** Whose durable mirror the store is currently pointed at — so a scope switch
 *  can drop the account it just left behind (see below). */
let mirrorOwner: string | null = accountScope.owner();

accountScope.register({
  reload: () => {
    const prev = mirrorOwner;
    mirrorOwner = accountScope.owner();
    // Whatever was owed to the outgoing account's restore is not owed to the
    // incoming one's.
    absorbedAhead = null;
    // Walking away from an account (sign-out, or straight into another one)
    // drops its durable copy too — accountScope.clearAccount purges its
    // localStorage buckets for the same reason, so that a recycled username on a
    // shared device inherits nothing. Nothing real is lost: the next sign-in
    // restores from the account mirror.
    //
    // UNLESS the account's practice is held (accountScope.practiceHeld): the
    // sign-out could not upload these minutes — offline, a dead token — so
    // clearAccount is about to leave the localStorage buckets in place under this
    // account's own scope for its next sign-in to push. The durable copy exists
    // to outlive exactly the WebView storage those buckets live in; deleting it
    // here made the hold only as good as localStorage, which iOS evicts, so the
    // minutes the hold promised to keep could still vanish before the account
    // came back. Kept under the same scope, where nothing but this account can
    // read it, and dropped on the next sign-out once the push has landed.
    if (prev !== null && prev !== mirrorOwner) {
      if (!accountScope.practiceHeld(prev)) clearStudioMirror(prev);
      // …and the LIVE session goes with its owner. It used to survive, because
      // it is runtime state that only reload() touches and, at the time, nothing
      // auto-closed an ambient one (BreakScreen excludes those from the
      // countdown; the ticker's quiet expiry came later), so the
      // next account's leave() posted THIS account's session, timeline and
      // passive observation to the student model — recordStudioSession re-reads
      // the token at post time — and a public/friends session re-opened its
      // studio room under the new token.
      //
      // Discarded rather than leave()d: the outgoing token is already being torn
      // down by the time this runs, so the post could not land under its owner
      // anyway, and a summary screen for the account that just left is the last
      // thing the next one should see. The practice minutes are not lost — they
      // were accrued into that account's day buckets a second at a time.
      resetStudioListener();
      useStudioSession.setState({ ...idleSession(), summary: null });
    }
    useStudioSession.setState(loadStored());
    void hydrateFromMirror();
  },
  absorbAnon: (readAnon) => {
    // The anonymous durable copy is absorbed the same way its localStorage twin
    // is — by being dropped once the account has taken the data over.
    clearStudioMirror(null);
    const anon = parseStored(readAnon(KEY));
    if (isEmpty(anon.totals) && isEmpty(anon.breakTotals)) return;
    // One-time absorption of time accrued signed out on this device, so the
    // buckets are disjoint accruals: summing is correct (unlike the account
    // backup's re-mergeable snapshots, where max wins).
    const cur = useStudioSession.getState();
    const stored: StoredTime = {
      totals: mergeTotals(cur.totals, anon.totals),
      breakTotals: mergeTotals(cur.breakTotals, anon.breakTotals),
    };
    // Owed to the restore if the account's mirror has not been pulled yet (see
    // absorbedAhead); an absorb onto already-restored buckets is simply right.
    if (!pullLanded()) absorbedAhead = absorbedAhead ? mergeTotals(absorbedAhead, anon.totals) : anon.totals;
    persistTotals(stored, true);
    useStudioSession.setState(stored);
  },
  // Minutes are the headline of the claim question, and the reason it exists:
  // this is the one bucket absorption SUMS, so a shared device inflated the
  // signing-in account's practice time by everyone else's.
  anonClaim: (readAnon) => {
    const minutes = Math.floor(parseStored(readAnon(KEY)).totals.lifetimeMs / 60_000);
    return minutes > 0 ? { minutes } : null;
  },
  // Disowned: drop the durable copy as well. clearStudioMirror(null) is the anon
  // mirror — without it hydrateFromMirror() would put the minutes straight back.
  discardAnon: () => clearStudioMirror(null),
  // The mirror file is named after the owner too, so a rename that only moved the
  // localStorage keys orphaned it under the old name — out of reach of the app, of
  // the sign-out purge and of account deletion, i.e. unerasable.
  rename: (from, to) => {
    renameStudioMirror(from, to);
    if (mirrorOwner === from) mirrorOwner = to;
  },
});

// Boot: paint from localStorage (already done, synchronously, above), then fold
// in the durable copy as soon as it can be read. On a device that kept its
// storage this changes nothing; on one that lost it, this is what puts today's
// practice back on the clock — with no network, and before the account mirror
// could have answered. A no-op off-device.
void hydrateFromMirror();
