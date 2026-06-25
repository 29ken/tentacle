/**
 * Studio practice-time — pure logic (storage-free, fully unit-testable).
 *
 * The Studio's headline job is "how much have you practiced". This module owns
 * the time math: per-day accrual buckets, today / this-week / lifetime rollups,
 * a storage-bounding prune, and the compact "1h 23m" formatter. The Zustand
 * store (useStudioSession) and the per-second ticker (useStudioTicker) wrap it;
 * the server sync (a later phase) reads the same day buckets.
 */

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

export function weekMs(totals: StudioTotals, d: Date = new Date()): number {
  return weekDayKeys(d).reduce((sum, k) => sum + (totals.daily[k] ?? 0), 0);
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

/** Compact human duration: "45s", "23m", "1h 23m" (rounds to whole minutes
 *  once past a minute, since the practice display doesn't need second-precision). */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}
