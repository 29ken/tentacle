/**
 * How the History tab organises the record — pure, storage-free.
 *
 * Two ways to read the same runs: BY PIECE (what am I working on, and how is
 * it going) and BY DAY (what did I do, and when). A filter narrows both, a
 * search finds a piece by name, and a sort orders the pieces. None of it
 * touches the store: the store stays a capped cache and the archive stays the
 * uncapped truth, exactly as before.
 */
import { dayKey, type StudioTotals } from "../state/studioTime.ts";
import { dayOf, type PieceGroup, type PracticeRun } from "../state/history.ts";
import { ACTIVE_DAY_MS, shiftDay } from "./insights.ts";

export type RunFilter = "all" | "graded" | "live" | "scales";

export const RUN_FILTERS: { id: RunFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "graded", label: "Graded" },
  { id: "live", label: "Live" },
  { id: "scales", label: "Scales" },
];

export function matchesFilter(run: PracticeRun, filter: RunFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "graded":
      return run.kind === "upload";
    case "live":
      return run.kind === "live";
    case "scales":
      return run.key.startsWith("scale:");
  }
}

/** The runs that pass the filter and (when `query` is non-blank) whose piece
 *  title contains it, case-insensitively. */
export function filterRuns(runs: PracticeRun[], filter: RunFilter, query = ""): PracticeRun[] {
  const q = query.trim().toLowerCase();
  return runs.filter((r) => matchesFilter(r, filter) && (!q || r.title.toLowerCase().includes(q)));
}

export type PieceSort = "recent" | "most" | "best" | "improved";

export const PIECE_SORTS: { id: PieceSort; label: string }[] = [
  { id: "recent", label: "Recent" },
  { id: "most", label: "Most played" },
  { id: "best", label: "Best score" },
  { id: "improved", label: "Most improved" },
];

/** The sort after `sort` in the cycle a single tap walks. */
export function nextSort(sort: PieceSort): PieceSort {
  const i = PIECE_SORTS.findIndex((s) => s.id === sort);
  return PIECE_SORTS[(i + 1) % PIECE_SORTS.length].id;
}

const newest = (g: PieceGroup) => g.runs.reduce((m, r) => (r.date > m ? r.date : m), "");
const climb = (g: PieceGroup) => (g.trend.length > 1 ? g.trend[g.trend.length - 1] - g.trend[0] : null);

/** Order the piece groups. Stable, so ties keep their most-recent-first order. */
export function sortPieces(groups: PieceGroup[], sort: PieceSort): PieceGroup[] {
  const byRecent = [...groups].sort((a, b) => (newest(a) > newest(b) ? -1 : newest(a) < newest(b) ? 1 : 0));
  switch (sort) {
    case "recent":
      return byRecent;
    case "most":
      // Takes ON RECORD, not takes in the display cache — otherwise every piece
      // past the cap sorts as if it had been played the same number of times.
      return byRecent.sort((a, b) => b.totalRuns - a.totalRuns);
    case "best":
      return byRecent.sort((a, b) => b.best - a.best);
    case "improved":
      // A single take has no climb to rank; those sink below every real trend.
      return byRecent.sort((a, b) => (climb(b) ?? -Infinity) - (climb(a) ?? -Infinity));
  }
}

export interface DayEntry {
  /** "YYYY-MM-DD". */
  day: string;
  /** Studio time that day (0 when the clock saw nothing). */
  ms: number;
  /** Takes that day, newest first. */
  runs: PracticeRun[];
}

/**
 * The record as a journal: one entry per day, newest first.
 *
 * Every day with a take is in — however old, the runs on screen are what the
 * reader has paged in and each deserves its date. Days the clock saw but no
 * take was graded are added for the last `windowDays` only: further back they
 * would swamp the takes, and the calendar already shows time at that range.
 */
export function journalDays(
  runs: PracticeRun[],
  totals: Pick<StudioTotals, "daily">,
  now: Date = new Date(),
  windowDays = 42,
): DayEntry[] {
  const byDay = new Map<string, PracticeRun[]>();
  for (const r of runs) {
    const day = dayOf(r.date);
    const list = byDay.get(day) ?? [];
    list.push(r);
    byDay.set(day, list);
  }
  for (let i = 0; i < windowDays; i++) {
    const day = dayKey(shiftDay(now, i));
    if ((totals.daily[day] ?? 0) >= ACTIVE_DAY_MS && !byDay.has(day)) byDay.set(day, []);
  }
  return [...byDay.entries()]
    .sort((a, b) => (a[0] > b[0] ? -1 : a[0] < b[0] ? 1 : 0))
    .map(([day, list]) => ({
      day,
      ms: totals.daily[day] ?? 0,
      runs: list.sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : 0)),
    }));
}
