/**
 * Studio session + practice-time store (Zustand).
 *
 * Two halves:
 *   • the durable practice totals (per-day buckets + lifetime) — PERSISTED to
 *     localStorage, same guarded pattern as useHistory/useDailyProgress; and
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
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";
import {
  resetStudioListener,
  setStudioListenerActiveMs,
  takeStudioObservation,
} from "./studioListener.ts";
import {
  addMs,
  emptyTotals,
  pruneDaily,
  STUDIO_VERSION,
  todayMs,
  type StudioTotals,
  type StudioVisibility,
} from "./studioTime.ts";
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
}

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
}

function parseTotals(raw: string | null): StudioTotals {
  try {
    if (!raw) return emptyTotals();
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    const daily = parsed?.totals?.daily;
    const lifetimeMs = parsed?.totals?.lifetimeMs;
    if (!daily || typeof daily !== "object" || typeof lifetimeMs !== "number") return emptyTotals();
    // Drop any non-numeric day entries defensively.
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(daily)) if (typeof v === "number" && v >= 0) clean[k] = v;
    return pruneDaily({ daily: clean, lifetimeMs });
  } catch {
    return emptyTotals();
  }
}

function loadTotals(): StudioTotals {
  if (!canStore()) return emptyTotals();
  try {
    return parseTotals(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return emptyTotals();
  }
}

// Throttle disk writes: the ticker accrues every second, but a tiny JSON blob
// need not hit storage that often. Flush at most every 10s, and force a flush on
// the events that matter (leaving the studio, app backgrounding).
let lastPersist = 0;
function persistTotals(totals: StudioTotals, force = false): void {
  if (!canStore()) return;
  const now = Date.now();
  if (!force && now - lastPersist < 10_000) return;
  lastPersist = now;
  try {
    const payload: Persisted = { version: STUDIO_VERSION, totals };
    localStorage.setItem(scopedKey(KEY), JSON.stringify(payload));
  } catch {
    /* over quota / disabled — keep the in-memory totals */
  }
}

/** Don't bother the student model with sub-minute studio visits. */
const MIN_RECORD_MS = 60_000;
/** Below this much practice, leaving is silent — a mis-tap in and straight back
 *  out doesn't deserve a full-screen report. */
const MIN_SUMMARY_MS = 10_000;
/** Journal cap: keeps the leave() payload bounded on marathon sessions. */
const MAX_TIMELINE_EVENTS = 500;

/**
 * Snapshot the session that is ending. Called from leave() *before* the reset,
 * so it reads the live counters; returns null for a visit too short to report.
 */
function buildSummary(s: StudioState, session: StudioSession): StudioLeaveSummary | null {
  if (s.sessionMs < MIN_SUMMARY_MS) return null;
  // A break still running when they walk out still happened — bank it here too.
  const breakMs =
    s.sessionBreakMs +
    (s.onBreak && s.breakSince != null ? Math.max(0, Date.now() - s.breakSince) : 0);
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
  /** Date.now() when the current break began — the break screen counts up from
   *  here. Null whenever the clock is running. */
  breakSince: number | null;
  totals: StudioTotals;
  /** What the player is practising right now ("" in the lobby) — reported to
   *  anyone watching a public/friends studio (see useStudioPresence). */
  activeTool: string;
  /** Active ms accrued in the CURRENT session (runtime only, resets on enter).
   *  Feeds the student model on leave; the daily buckets stay the display truth. */
  sessionMs: number;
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
  /** Close the studio; flushes totals to disk and raises the summary. */
  leave: () => void;
  /** Dismiss the summary screen (its "Done"). */
  dismissSummary: () => void;
  setVisibility: (v: StudioVisibility) => void;
  /** Idle detector only (useStudioTicker) — starts/ends an *automatic* break. */
  setBreak: (b: boolean) => void;
  /** App routing only: the session moved onto (or off) a browse screen. */
  setBrowsing: (b: boolean) => void;
  /** The player stepped away on purpose; the clock holds until resume(). */
  startBreak: () => void;
  /** End the break and start counting again (the break screen's button). */
  resume: () => void;
  /** Add practiced time to today's bucket + lifetime (throttled persist). */
  accrue: (ms: number) => void;
  /** Force-write totals to disk now (e.g. on app background). */
  flush: () => void;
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

  /** Bank the running break's wall time — call whenever a break ends. */
  const bankBreak = (s: Pick<StudioState, "breakSince" | "sessionBreakMs">): number =>
    s.breakSince != null ? s.sessionBreakMs + Math.max(0, Date.now() - s.breakSince) : s.sessionBreakMs;

  /** Reset every per-session field and open a fresh session. */
  const begin = (visibility: StudioVisibility, origin: StudioOrigin) => {
    resetStudioListener(); // passive observation starts with the session
    set({
      session: { startedAt: new Date().toISOString(), visibility, origin },
      onBreak: false,
      breakManual: false,
      browsing: false,
      breakSince: null,
      activeTool: "",
      sessionMs: 0,
      sessionTools: [],
      sessionEvents: [],
      sessionBreakMs: 0,
      summary: null, // a new session clears the last one's report
    });
  };

  return {
    session: null,
    onBreak: false,
    breakManual: false,
    browsing: false,
    breakSince: null,
    totals: loadTotals(),
    activeTool: "",
    sessionMs: 0,
    sessionTools: [],
    sessionEvents: [],
    sessionBreakMs: 0,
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

    leave: () => {
      const state = get();
      const { session, sessionMs, sessionTools, sessionEvents, totals } = state;
      persistTotals(totals, true);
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
        session: null,
        onBreak: false,
        breakManual: false,
        browsing: false,
        breakSince: null,
        activeTool: "",
        sessionMs: 0,
        sessionTools: [],
        sessionEvents: [],
        sessionBreakMs: 0,
        summary: session ? buildSummary(state, session) : null,
      });
    },

    dismissSummary: () => set({ summary: null }),

    setVisibility: (visibility) =>
      set((s) => (s.session ? { session: { ...s.session, visibility } } : s)),

    setBreak: (onBreak) =>
      set((s) => {
        if (s.onBreak === onBreak) return s;
        // A chosen break outranks the detector — only resume() ends one, so a
        // note played while the break screen is up can't restart the clock.
        if (!onBreak && s.breakManual) return s;
        return {
          onBreak,
          breakManual: false,
          breakSince: onBreak ? Date.now() : null,
          sessionBreakMs: onBreak ? s.sessionBreakMs : bankBreak(s),
          sessionEvents: journal(s, onBreak ? "break_start" : "break_end"),
        };
      }),

    setBrowsing: (browsing) =>
      set((s) => {
        if (!s.session || s.browsing === browsing) return s;
        if (browsing) {
          // Stop the clock as the screen opens, not a minute into the search.
          // Clearing the activity signal is what makes it immediate: the ticker
          // reads "silent since forever", so only sound heard from HERE ON — via
          // the loudness monitor, which stays open through a browse pause — can
          // start it again.
          resetPlaying();
          // Already paused (idle, or the player's own break): keep that break's
          // clock and reason, just note that we're browsing now.
          if (s.onBreak) return { browsing };
          return {
            browsing,
            onBreak: true,
            breakManual: false,
            breakSince: Date.now(),
            sessionEvents: journal(s, "break_start", "browsing"),
          };
        }
        // Back on a screen you play on. Re-seed the signal so the ticker doesn't
        // instantly re-break on the silence we just declared.
        markPlaying();
        // A break the player chose outlives the search — only Resume ends that.
        if (!s.onBreak || s.breakManual) return { browsing };
        return {
          browsing,
          onBreak: false,
          breakSince: null,
          sessionBreakMs: bankBreak(s),
          sessionEvents: journal(s, "break_end"),
        };
      }),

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
      set((s) => {
        if (!s.onBreak) return s;
        return {
          onBreak: false,
          breakManual: false,
          breakSince: null,
          sessionBreakMs: bankBreak(s),
          sessionEvents: journal(s, "break_end"),
        };
      });
    },

    accrue: (ms) => {
      if (!(ms > 0)) return;
      const totals = addMs(get().totals, ms);
      persistTotals(totals);
      const sessionMs = get().sessionMs + ms;
      setStudioListenerActiveMs(sessionMs); // keep the listener's fatigue clock in step
      set({ totals, sessionMs });
    },

    flush: () => persistTotals(get().totals, true),
  };
});

accountScope.register({
  // The live session (if any) keeps running — only whose totals we accrue
  // into changes with the scope.
  reload: () => useStudioSession.setState({ totals: loadTotals() }),
  absorbAnon: (readAnon) => {
    const anon = parseTotals(readAnon(KEY));
    if (anon.lifetimeMs <= 0 && Object.keys(anon.daily).length === 0) return;
    // One-time absorption of time accrued signed out on this device, so the
    // buckets are disjoint accruals: summing is correct (unlike the account
    // backup's re-mergeable snapshots, where max wins).
    const cur = useStudioSession.getState().totals;
    const daily = { ...cur.daily };
    for (const [day, ms] of Object.entries(anon.daily)) daily[day] = (daily[day] ?? 0) + ms;
    const totals = pruneDaily({ daily, lifetimeMs: cur.lifetimeMs + anon.lifetimeMs });
    persistTotals(totals, true);
    useStudioSession.setState({ totals });
  },
});
