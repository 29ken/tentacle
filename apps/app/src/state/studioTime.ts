/**
 * Studio practice-time — pure logic (storage-free, fully unit-testable).
 *
 * The Studio's headline job is "how much have you practiced". This module owns
 * the time math: per-day accrual buckets, today / this-week / lifetime rollups,
 * a storage-bounding prune, and the compact "1h 23m" formatter. The Zustand
 * store (useStudioSession) and the per-second ticker (useStudioTicker) wrap it;
 * the server sync (a later phase) reads the same day buckets.
 */

import type { StudioTimelineEvent } from "../api/student.ts";

/** Who can find and hop into a live studio. Time is tracked regardless. */
export type StudioVisibility = "public" | "friends" | "private";

/** Accrued, persisted practice time. `daily` maps a local calendar day
 *  ("YYYY-MM-DD") to milliseconds practiced that day; `lifetimeMs` is the
 *  all-time total (kept separately so pruning old day buckets never loses it). */
export interface StudioTotals {
  daily: Record<string, number>;
  lifetimeMs: number;
}

export const STUDIO_VERSION = 1;

/** Keep at most this many recent day buckets — a couple of years, plenty for a
 *  weekly view and a future heat-map, while bounding the localStorage blob. */
export const MAX_DAILY_DAYS = 800;

export function emptyTotals(): StudioTotals {
  return { daily: {}, lifetimeMs: 0 };
}

/** Local calendar day as YYYY-MM-DD (roll-over follows the player's own clock). */
export function dayKey(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Day keys for the current Monday-started week, oldest → today (inclusive). */
export function weekDayKeys(d: Date = new Date()): string[] {
  // getDay(): 0=Sun..6=Sat. Convert to days since Monday (Mon→0 … Sun→6).
  const sinceMonday = (d.getDay() + 6) % 7;
  const keys: string[] = [];
  for (let back = sinceMonday; back >= 0; back--) {
    // Constructor arithmetic handles month/year boundaries.
    keys.push(dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back)));
  }
  return keys;
}

/** Add `ms` of practice to `day`, returning new totals (never mutates input). */
export function addMs(totals: StudioTotals, ms: number, day: string = dayKey()): StudioTotals {
  if (!(ms > 0)) return totals;
  return {
    daily: { ...totals.daily, [day]: (totals.daily[day] ?? 0) + ms },
    lifetimeMs: totals.lifetimeMs + ms,
  };
}

export function todayMs(totals: StudioTotals, day: string = dayKey()): number {
  return totals.daily[day] ?? 0;
}

/**
 * One day's practised time as the whole minutes the ACCOUNT holds.
 *
 * This rounding isn't a display choice — it's the resolution practice time has
 * the moment it leaves the device: the mirror stores whole minutes per day
 * (state/useStudioStatsSync), and the leaderboard adds those up. Round rather
 * than floor, because that is what is already stored server-side and the mirror
 * keeps the MAX per day, so a floored push could never bring a day back down.
 */
export function dayMinutes(ms: number): number {
  return Math.round(Math.max(0, ms) / 60_000);
}

/**
 * Whole minutes practised this week — rounded PER DAY, then added up.
 *
 * The order of those two steps is the whole point. The leaderboard sums the
 * account's per-day whole minutes, so a device that instead summed raw ms and
 * rounded once at the end read a minute low against it: 13.6 + 14.5 minutes is
 * "28" summed-then-rounded, but 14 + 15 = "29" the way the board counts it, and
 * the same week showed both numbers on the same phone. Round each day exactly
 * as the mirror does, and the two are the same number by construction.
 */
export function weekMinutes(totals: StudioTotals, d: Date = new Date()): number {
  return weekDayKeys(d).reduce((sum, k) => sum + dayMinutes(totals.daily[k] ?? 0), 0);
}

/**
 * This week's practised time in ms — quantised to `weekMinutes`.
 *
 * Four screens show "this week" (the home widget, the skin hero, Karaoke's door
 * and the Studio) and each formatted this its own way: two floored the total,
 * one rounded it. That alone could print 28m on one screen and 29m on the next
 * from one number. Handing them a value that is ALREADY a whole number of
 * minutes makes every formatter agree — with each other, and with the board.
 */
export function weekMs(totals: StudioTotals, d: Date = new Date()): number {
  return weekMinutes(totals, d) * 60_000;
}

/**
 * Fold the account's mirrored practice time back into this device's totals.
 *
 * MAX per day, never a sum: the mirror is itself MAX-merged server-side, so the
 * days it returns already include this device's own pushes — adding them would
 * count the same afternoon twice. Max also makes a repeated restore a no-op,
 * and means a stale mirror can never shrink what the device knows.
 *
 * `lifetimeMs` is its own accumulator (the day buckets are capped at
 * MAX_DAILY_DAYS, so they can't be summed to get it), and the account's total
 * covers all of history rather than just the returned tail — so it takes the
 * larger of the two.
 */
export function restoreTotals(
  cur: StudioTotals,
  minutes: Record<string, number>,
  lifetimeMinutes: number,
): StudioTotals {
  const daily: Record<string, number> = {};
  for (const [day, mins] of Object.entries(minutes)) daily[day] = Math.max(0, mins) * 60_000;
  return maxMergeTotals(cur, { daily, lifetimeMs: Math.max(0, lifetimeMinutes) * 60_000 });
}

/**
 * MAX-merge one set of totals into another — the shape every *restore* takes.
 *
 * Both restores (the account mirror above, and the on-device durable copy —
 * state/studioMirror) are re-mergeable SNAPSHOTS of the same buckets rather than
 * disjoint accruals, so the larger of the two wins per day and a repeat merge is
 * a no-op. Summing would count the same afternoon twice; letting the incoming
 * copy win outright would let a stale one SHRINK what the device knows.
 *
 * Returns the input unchanged when nothing was new, so callers can skip the
 * write (and the re-render) on the common "already up to date" path.
 */
export function maxMergeTotals(cur: StudioTotals, add: StudioTotals): StudioTotals {
  const daily = { ...cur.daily };
  let changed = false;
  for (const [day, ms] of Object.entries(add.daily)) {
    if (typeof ms === "number" && ms > (daily[day] ?? 0)) {
      daily[day] = ms;
      changed = true;
    }
  }
  const lifetimeMs = Math.max(cur.lifetimeMs, add.lifetimeMs);
  if (!changed && lifetimeMs === cur.lifetimeMs) return cur;
  return pruneDaily({ daily, lifetimeMs });
}

/** Drop the oldest day buckets beyond MAX_DAILY_DAYS (lifetimeMs is untouched). */
export function pruneDaily(totals: StudioTotals, keep: number = MAX_DAILY_DAYS): StudioTotals {
  const keys = Object.keys(totals.daily);
  if (keys.length <= keep) return totals;
  const kept = keys.sort().slice(keys.length - keep); // ascending → newest tail
  const daily: Record<string, number> = {};
  for (const k of kept) daily[k] = totals.daily[k];
  return { daily, lifetimeMs: totals.lifetimeMs };
}

/* --- Billing grace -------------------------------------------------------
   Two different questions get asked about the same silence, and they want very
   different answers:

     • "has the player walked away?" — a minute of quiet (BREAK_AFTER_MS, in
       useStudioTicker), after which the break screen takes over; and
     • "does this silence still count as practice?" — the rest between phrases,
       a page turn, re-setting the bow. Seconds, not a minute.

   One number used to answer both, so the clock billed a full minute of quiet
   after *every* stop — and a stop happens constantly. Twenty of them in an hour
   is ten minutes nobody played. Splitting the two leaves the break screen
   exactly as forgiving as it was while the clock counts only what was played. */

/**
 * Silence still billed as practice, measured from the last sound heard.
 *
 * Thirty seconds, not ten (Ken): ten was strict enough to be *wrong about the
 * player*. Reading the next line, working out a fingering, marking a bar, tuning
 * a peg by hand, a teacher talking — all of that is practice, and all of it goes
 * quiet for longer than ten seconds, so the clock kept stopping on someone who
 * had never left. Half a minute is still nowhere near the break threshold, so
 * genuinely walking away is caught exactly as fast as before; it just no longer
 * treats a pause for thought as absence.
 */
export const BILL_GRACE_MS = 30_000;

/**
 * How much of one tick to bill: the part of it the grace window covers.
 *
 * `idleMs` is the silence measured at the END of the tick, so the tick spans
 * [idleMs - dtMs, idleMs] of silence and we bill its overlap with [0, graceMs].
 * Working in overlaps (rather than "was it quiet when we looked?") is what makes
 * the total independent of where the tick boundaries happen to fall: every
 * played stretch bills its own length plus exactly one grace tail.
 *
 * A never-played session reads Infinity idle and bills nothing.
 */
export function billableMs(idleMs: number, dtMs: number, graceMs: number = BILL_GRACE_MS): number {
  const dt = Math.max(0, dtMs);
  const idleAtStart = Math.max(0, idleMs - dt);
  return Math.min(dt, Math.max(0, graceMs - idleAtStart));
}

/* --- Breaks --------------------------------------------------------------
   A break is a fixed five minutes, not an open-ended pause. Once it runs out
   the studio closes the session itself (see BreakScreen) instead of leaving a
   stopped clock up for the rest of the afternoon: a session you walked away
   from an hour ago is over, and ending it there is what keeps the summary —
   and the day's totals it feeds — honest. */

/** How long a break runs before the session wraps itself up. */
export const BREAK_LIMIT_MS = 5 * 60_000;
/** The tail of the countdown, shown in red: come back now, or it closes. */
export const BREAK_URGENT_MS = 60_000;

/**
 * Ms left on the break countdown, clamped to [0, BREAK_LIMIT_MS].
 *
 * Derived from the wall clock rather than counted down tick by tick, so a phone
 * that slept through the break comes back to the truth (and expires straight
 * away) instead of to a timer that quietly stopped with the screen.
 */
export function breakRemainingMs(since: number | null, now: number): number {
  if (since == null) return BREAK_LIMIT_MS;
  return Math.min(BREAK_LIMIT_MS, Math.max(0, since + BREAK_LIMIT_MS - now));
}

/** Clock-style duration so the live practice clock visibly ticks the seconds:
 *  "0:45", "1:00", "23:30" under an hour; "1:23:05" once past an hour. */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** How long one stretch lasted, for the session timeline: "20s", "4m", "1h 05m".
 *  Coarser than formatDuration — a timeline row wants "4m", not "4:07". */
export function formatSpan(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${String(m).padStart(2, "0")}m` : `${h}h`;
}

/** Label for time in the studio outside any tool — playing to the room itself. */
export const LOBBY_LABEL = "Free practice";

/** One stretch of a finished session, as the leave summary lists it. */
export interface StudioSegment {
  kind: "lobby" | "tool" | "break";
  /** The tool's name, or LOBBY_LABEL / "Break". */
  label: string;
  /** Wall ms from the session start to when this stretch began. */
  atMs: number;
  /** How long the stretch lasted, in wall ms. */
  durationMs: number;
}

/**
 * Fold the session journal into the contiguous stretches to show on leaving.
 *
 * The journal marks *transitions* (a tool opened, a break started/ended); a
 * stretch runs from its marker to the next one, and the last runs to the end of
 * the session. Three details make it read honestly:
 *   • a session opens in the lobby, so that is the first stretch;
 *   • ending a break returns you to wherever you were, not to a blank;
 *   • zero-length stretches (tapping through tools) are dropped, and stretches
 *     left adjacent by that are merged, so one visit reads as one row.
 */
export function buildStudioTimeline(
  events: readonly StudioTimelineEvent[],
  totalWallMs: number,
): StudioSegment[] {
  const total = Math.max(0, totalWallMs);
  type Marker = Omit<StudioSegment, "durationMs">;
  const start: Marker = { kind: "lobby", label: LOBBY_LABEL, atMs: 0 };
  const markers: Marker[] = [start];
  // Where the player was before the current break — restored when it ends.
  let place: Marker = start;

  for (const ev of events) {
    const atMs = Math.min(Math.max(0, ev.at_ms), total);
    if (ev.kind === "tool" && ev.detail) {
      place = { kind: "tool", label: ev.detail, atMs };
      markers.push(place);
    } else if (ev.kind === "lobby") {
      place = { kind: "lobby", label: LOBBY_LABEL, atMs };
      markers.push(place);
    } else if (ev.kind === "break_start") {
      markers.push({ kind: "break", label: "Break", atMs });
    } else if (ev.kind === "break_end") {
      markers.push({ ...place, atMs });
    }
  }

  const out: StudioSegment[] = [];
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    const end = i + 1 < markers.length ? markers[i + 1].atMs : total;
    const durationMs = end - m.atMs;
    if (!(durationMs > 0)) continue; // a stretch nobody spent time in
    const prev = out[out.length - 1];
    if (prev && prev.kind === m.kind && prev.label === m.label) prev.durationMs += durationMs;
    else out.push({ ...m, durationMs });
  }
  return out;
}

/** One activity's whole share of a session, as the leave summary reports it. */
export interface StudioActivity {
  kind: "lobby" | "tool";
  /** What to call it — already folded (e.g. "Scales", "Repertoire"). */
  label: string;
  /** The journal name behind it, to look an icon up by: the longest-running of
   *  the names that folded into this row. */
  iconKey: string;
  /** Every stretch of it, added up, in wall ms. */
  totalMs: number;
}

/**
 * Fold the session's stretches into one line per activity — how the summary
 * reports a visit. Nobody wants a blow-by-blow of eleven tool switches; they
 * want "scales 20m, repertoire 35m, tuning 2m".
 *
 * `rename` maps a journaled tool name onto the activity it belongs to, so two
 * doors into the same room (a "Fundamentals" tap and a "Scales & arpeggios"
 * practice-set step) come out as one row. Breaks are dropped: they aren't work,
 * and the summary already reports them as their own headline number — which
 * also makes these rows add up to the session total.
 *
 * Longest first, since "where did the time go" is the question being asked.
 */
export function tallyStudioActivity(
  segments: readonly StudioSegment[],
  rename: (label: string) => string = (l) => l,
): StudioActivity[] {
  const byLabel = new Map<string, StudioActivity & { iconMs: number }>();
  for (const seg of segments) {
    if (seg.kind === "break") continue;
    const label = rename(seg.label);
    const row = byLabel.get(label);
    if (!row) {
      byLabel.set(label, {
        kind: seg.kind,
        label,
        iconKey: seg.label,
        iconMs: seg.durationMs,
        totalMs: seg.durationMs,
      });
      continue;
    }
    row.totalMs += seg.durationMs;
    // The row wears the face of whichever stretch it mostly was.
    if (seg.durationMs > row.iconMs) {
      row.kind = seg.kind;
      row.iconKey = seg.label;
      row.iconMs = seg.durationMs;
    }
  }
  return [...byLabel.values()]
    .sort((a, b) => b.totalMs - a.totalMs)
    .map(({ iconMs: _iconMs, ...row }) => row);
}

/** Coarse total for profiles / the leaderboard: "45m", "3h", "12h 30m". Whole
 *  minutes (seconds don't matter for a lifetime/weekly total). */
export function formatPractisedTime(totalMinutes: number): string {
  const total = Math.max(0, Math.floor(totalMinutes));
  if (total < 60) return `${total}m`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}
