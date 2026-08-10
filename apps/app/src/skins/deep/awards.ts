/**
 * The Deep's honors — treasures earned from real PLAYING, beyond the two
 * milestone ladders (hours / streak):
 *
 *   first90    the cowrie — first take ≥90, once ever
 *   piece:*    an engraved find — a piece reaches recital-ready (two ≥90 takes
 *              on DIFFERENT days), one per piece
 *   rep5/10/25 the amphora line — recital-ready repertoire counts
 *   fall4/8/12 whale-fall vertebrae — distinct scale exercises mastered (≥90);
 *   fall16     …and the skull, the den's centerpiece
 *   week       a shore-worn pebble per perfect week (7/7 days ≥15 studio min),
 *              one slot, counted
 *
 * DURABILITY is the point of this store: the runs list is a capped display
 * cache, so observations are recorded here the moment they're seen and never
 * removed — an award can outlive the run that earned it. Everything is
 * account-scoped (SCOPED_BASES) and backed up to the account (deepBackup) like
 * the ceremony ledger — an honor should outlive the device too.
 *
 * Anti-cheese (client-side v1): takes must grade at least MIN_GRADED notes
 * (no three-note wonders), recital-ready needs two ≥90 takes on different
 * days, weeks count studio minutes (never app-opens), one pebble per calendar
 * week by construction. The difficulty floor ("no farming easy pieces at
 * 500h") needs the student-model band on runs — deferred until the
 * accidental-take gate lands server-side.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { dayOf, type PracticeRun } from "../../state/history.ts";
import { localStateIsComplete } from "../../state/syncStatus.ts";
import type { StudioTotals } from "../../state/studioTime.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";

const KEY = "tentacle.deep.awards.v1";

/** A take must grade at least this many notes to count toward honors. */
export const MIN_GRADED = 12;
/** The honors bar — same as the concept's "clean performance". */
export const CLEAN = 90;
/** A perfect-week day needs this much studio time. */
export const WEEK_DAY_MIN = 15;

/** Distinct mastered scale exercises per whale-fall rung; 16 is the skull. */
export const FALL_RUNGS = [4, 8, 12, 16] as const;
/** Recital-ready piece counts per amphora rung. */
export const REP_RUNGS = [5, 10, 25] as const;

export interface PieceProgress {
  title: string;
  /** ISO days that saw a ≥90 take (capped at 2 — that's recital-ready). */
  days: string[];
  /** Stamped when the second distinct day landed. */
  ready: string | null;
}

export interface AwardsState {
  /** Stamped on the first sync — that scan's finds are history, not news. */
  initialized: string | null;
  first90: string | null;
  pieces: Record<string, PieceProgress>;
  /** Distinct scale exercises (scale:<label>) with a clean take → first date. */
  scales: Record<string, string>;
  /** Perfect weeks: count + the last week credited (Monday's day-key). */
  weekCount: number;
  lastWeek: string | null;
  /** Award ids whose retrieval ceremony has played (or was backfilled). */
  collected: string[];
}

export function emptyAwards(): AwardsState {
  return {
    initialized: null,
    first90: null,
    pieces: {},
    scales: {},
    weekCount: 0,
    lastWeek: null,
    collected: [],
  };
}

function parse(raw: string | null): AwardsState {
  if (!raw) return emptyAwards();
  try {
    const p = JSON.parse(raw);
    return {
      initialized: typeof p.initialized === "string" ? p.initialized : null,
      first90: typeof p.first90 === "string" ? p.first90 : null,
      pieces: p.pieces && typeof p.pieces === "object" ? p.pieces : {},
      scales: p.scales && typeof p.scales === "object" ? p.scales : {},
      weekCount: Number.isFinite(p.weekCount) ? p.weekCount : 0,
      lastWeek: typeof p.lastWeek === "string" ? p.lastWeek : null,
      collected: Array.isArray(p.collected)
        ? p.collected.filter((x: unknown) => typeof x === "string")
        : [],
    };
  } catch {
    return emptyAwards();
  }
}

function load(): AwardsState {
  if (!canStore()) return emptyAwards();
  try {
    return parse(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return emptyAwards();
  }
}

function save(s: AwardsState): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(s));
  } catch {
    /* in-memory only */
  }
}

/** A clean take that counts toward honors. */
function qualifies(r: PracticeRun): boolean {
  const graded = r.grades.green + r.grades.yellow + r.grades.red;
  return r.overall >= CLEAN && graded >= MIN_GRADED;
}

/** Monday day-key of the week containing an ISO day-key. */
export function weekOf(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, (m ?? 1) - 1, d ?? 1);
  const back = (date.getDay() + 6) % 7;
  const mon = new Date(y, (m ?? 1) - 1, (d ?? 1) - back);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${mon.getFullYear()}-${p(mon.getMonth() + 1)}-${p(mon.getDate())}`;
}

/** Complete perfect weeks in the totals, oldest→newest Monday keys. The
 *  CURRENT week is excluded until it's over — a pebble is a finished week. */
export function perfectWeeks(totals: StudioTotals, today: string): string[] {
  const byWeek = new Map<string, Set<string>>();
  for (const [day, ms] of Object.entries(totals.daily)) {
    if (ms >= WEEK_DAY_MIN * 60_000) {
      const w = weekOf(day);
      if (!byWeek.has(w)) byWeek.set(w, new Set());
      byWeek.get(w)!.add(day);
    }
  }
  const thisWeek = weekOf(today);
  return [...byWeek.entries()]
    .filter(([w, days]) => w !== thisWeek && days.size >= 7)
    .map(([w]) => w)
    .sort();
}

/** Pure merge of new observations into the state. Never removes anything. */
export function syncAwards(
  s: AwardsState,
  runs: PracticeRun[],
  totals: StudioTotals,
  today: string,
): AwardsState {
  let out = s;
  const touch = () => {
    if (out === s) out = { ...s, pieces: { ...s.pieces }, scales: { ...s.scales } };
  };

  for (const r of runs) {
    if (!qualifies(r)) continue;
    const day = dayOf(r.date);
    if (out.first90 == null) {
      touch();
      out.first90 = r.date;
    }
    if (r.key.startsWith("scale:")) {
      if (!(r.key in out.scales)) {
        touch();
        out.scales[r.key] = r.date;
      }
    } else {
      const prev = out.pieces[r.key];
      if (!prev || (prev.ready == null && !prev.days.includes(day))) {
        touch();
        const days = prev ? [...prev.days, day] : [day];
        out.pieces[r.key] = {
          title: r.title,
          days: days.slice(0, 2),
          ready: prev == null ? null : days.length >= 2 ? r.date : null,
        };
      }
    }
  }

  const weeks = perfectWeeks(totals, today);
  const fresh = out.lastWeek == null ? weeks : weeks.filter((w) => w > out.lastWeek!);
  if (fresh.length > 0) {
    touch();
    out.weekCount += fresh.length;
    out.lastWeek = weeks[weeks.length - 1];
  }

  return out;
}

/* ---- what the den shows ---- */

export interface AwardItem {
  id: string;
  artId: string;
  name: string;
  subtitle: string;
  /** Progress toward a locked award (absent when earned or unmeasurable). */
  frac?: number;
  peek?: string;
  earned: boolean;
}

export function readyCount(s: AwardsState): number {
  return Object.values(s.pieces).filter((p) => p.ready != null).length;
}

/** Every award slot the den renders, earned and locked alike, in shelf order. */
export function awardItems(s: AwardsState): AwardItem[] {
  const ready = readyCount(s);
  const fallCount = Object.keys(s.scales).length;
  const items: AwardItem[] = [];

  items.push({
    id: "first90",
    artId: "aw-cowrie",
    name: "The Cowrie",
    subtitle: "first clean performance",
    earned: s.first90 != null,
  });

  const engraved = Object.values(s.pieces).filter((p) => p.ready != null);
  items.push({
    id: "engravings",
    artId: "aw-engraved",
    name: "Engraved finds",
    subtitle:
      engraved.length === 0
        ? "a piece at recital-ready — two clean takes, different days"
        : `${engraved.length} piece${engraved.length === 1 ? "" : "s"} at recital-ready`,
    peek: engraved.length > 0 ? `×${engraved.length}` : undefined,
    earned: engraved.length > 0,
  });

  REP_RUNGS.forEach((n, i) => {
    items.push({
      id: `rep${n}`,
      artId: i === 0 ? "aw-shard" : i === 1 ? "aw-amphora" : "aw-bell",
      name: i === 0 ? "Amphora shard" : i === 1 ? "The Amphora" : "The Ship's Bell",
      subtitle: `${Math.min(ready, n)}/${n} pieces recital-ready`,
      frac: Math.min(1, ready / n),
      earned: ready >= n,
    });
  });

  FALL_RUNGS.forEach((n, i) => {
    items.push({
      id: `fall${n}`,
      artId: i === 3 ? "aw-skull" : "aw-vertebra",
      name: i === 3 ? "The Whale Skull" : `Whale-fall vertebra ${["I", "II", "III"][i]}`,
      subtitle: `${Math.min(fallCount, n)}/${n} scales mastered`,
      frac: Math.min(1, fallCount / n),
      earned: fallCount >= n,
    });
  });

  items.push({
    id: "weeks",
    artId: "aw-pebble",
    name: "Perfect weeks",
    subtitle:
      s.weekCount === 0 ? "seven days, fifteen minutes each" : `${s.weekCount} kept`,
    peek: s.weekCount > 0 ? `×${s.weekCount}` : undefined,
    earned: s.weekCount > 0,
  });

  return items;
}

/** Award ceremonies due: earned award slots not yet collected. The repeatable
 *  slots (engravings, weeks) re-queue when their count outruns the collected
 *  marker (ids carry the count: "engravings:3"). */
export function pendingAwards(s: AwardsState): { id: string; artId: string; name: string; subtitle: string }[] {
  if (s.initialized == null) return [];
  const due: { id: string; artId: string; name: string; subtitle: string }[] = [];
  const has = (id: string) => s.collected.includes(id);

  if (s.first90 != null && !has("first90"))
    due.push({ id: "first90", artId: "aw-cowrie", name: "The Cowrie", subtitle: "First clean performance" });

  for (const [key, p] of Object.entries(s.pieces)) {
    if (p.ready != null && !has(`piece:${key}`))
      due.push({
        id: `piece:${key}`,
        artId: "aw-engraved",
        name: p.title,
        subtitle: "recital-ready — engraved for the den",
      });
  }

  const ready = readyCount(s);
  for (const n of REP_RUNGS) {
    if (ready >= n && !has(`rep${n}`))
      due.push({
        id: `rep${n}`,
        artId: n === 5 ? "aw-shard" : n === 10 ? "aw-amphora" : "aw-bell",
        name: n === 5 ? "Amphora shard" : n === 10 ? "The Amphora" : "The Ship's Bell",
        subtitle: `${n} pieces recital-ready`,
      });
  }

  const fall = Object.keys(s.scales).length;
  for (const n of FALL_RUNGS) {
    if (fall >= n && !has(`fall${n}`))
      due.push({
        id: `fall${n}`,
        artId: n === 16 ? "aw-skull" : "aw-vertebra",
        name: n === 16 ? "The Whale Skull" : `Whale-fall vertebra ${["I", "II", "III"][FALL_RUNGS.indexOf(n)]}`,
        subtitle: `${n} scales mastered`,
      });
  }

  for (let k = 1; k <= s.weekCount; k++) {
    if (!has(`week:${k}`)) {
      due.push({
        id: `week:${k}`,
        artId: "aw-pebble",
        name: k === 1 ? "A Perfect Week" : `Perfect week ${k}`,
        subtitle: "seven days, none missed",
      });
      break; // one pebble ceremony per visit — the rest keep
    }
  }

  return due;
}

/* ---- the store ---- */

interface AwardsStore extends AwardsState {
  /** Scan the current caches; the FIRST scan backfills silently (history is
   *  adopted, not celebrated — same rule as the milestone ledger). */
  sync: (runs: PracticeRun[], totals: StudioTotals, today: string) => void;
  markCollected: (id: string) => void;
  /** Replace the hoard with the account's merged one (usePracticeSync). */
  hydrate: (s: AwardsState) => void;
}

export const useDeepAwards = create<AwardsStore>((set, get) => ({
  ...load(),
  sync: (runs, totals, today) => {
    const cur = get();
    // The first scan is a once-ever decision about what counts as history, so
    // it must see the WHOLE history: stamping it against a half-restored device
    // (signed in, account backup still in flight) marks almost nothing as
    // backfilled, and every real award then arrives as fresh news. An already-
    // initialized store keeps observing normally — offline included.
    if (cur.initialized == null && !localStateIsComplete(useCommunityAuth.getState().token)) return;
    let next = syncAwards(cur, runs, totals, today);
    if (cur.initialized == null) {
      // First sight of this account's history: everything found is backfilled
      // as already-collected, so adopting The Deep never queues a spam run.
      const backfill = pendingAwards({ ...next, initialized: new Date().toISOString() }).map((d) => d.id);
      // Repeatable pebbles: mark every historical week, not just the first.
      const weekIds = Array.from({ length: next.weekCount }, (_, i) => `week:${i + 1}`);
      next = {
        ...next,
        initialized: new Date().toISOString(),
        collected: [...new Set([...next.collected, ...backfill, ...weekIds])],
      };
    }
    if (next !== cur) {
      save(next);
      set(next);
    }
  },
  markCollected: (id) =>
    set((s) => {
      if (s.collected.includes(id)) return s;
      const next = { ...s, collected: [...s.collected, id] };
      save(next);
      return { collected: next.collected };
    }),
  hydrate: (s) => {
    save(s);
    set(s);
  },
}));

accountScope.register({
  reload: () => useDeepAwards.setState(load()),
  absorbAnon: (readAnon) => {
    // Same rule as the ledger: the anonymous hoard belongs to whoever signs
    // in, unless this account already has its own.
    if (useDeepAwards.getState().initialized != null) return;
    const anon = parse(readAnon(KEY));
    if (anon.initialized == null) return;
    save(anon);
    useDeepAwards.setState(anon);
  },
});
