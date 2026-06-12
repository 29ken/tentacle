/**
 * Practice history — pure logic (storage-free, fully unit-testable).
 *
 * Every COMPLETED run (live play-along or graded upload) becomes a PracticeRun.
 * The store keeps a bounded list; this module owns the shapes and the math:
 * grouping per piece, score trends, and the practice streak.
 */

export type RunKind = "live" | "upload";

export interface GradeCounts {
  green: number;
  yellow: number;
  red: number;
  missing: number;
}

export interface PracticeRun {
  id: string;
  /** Piece identity: "builtin:<id>" | "<source>:<ext_id>" | "own:<title>" | "scale:<label>" */
  key: string;
  title: string;
  date: string; // ISO
  kind: RunKind;
  bpm?: number;
  a4?: number;
  overall: number;
  pitch?: number | null;
  rhythm?: number | null;
  grades: GradeCounts;
}

export const MAX_RUNS = 200;

/** Prepend a run, enforcing the cap (newest first). */
export function addRun(runs: PracticeRun[], run: PracticeRun): PracticeRun[] {
  return [run, ...runs].slice(0, MAX_RUNS);
}

export interface PieceGroup {
  key: string;
  title: string;
  runs: PracticeRun[]; // newest first
  best: number;
  /** Chronological score trend, oldest → newest, e.g. [72, 81, 88]. */
  trend: number[];
}

/** Group runs per piece, most recently practiced piece first. */
export function groupByPiece(runs: PracticeRun[]): PieceGroup[] {
  const map = new Map<string, PracticeRun[]>();
  for (const r of runs) {
    const list = map.get(r.key) ?? [];
    list.push(r);
    map.set(r.key, list);
  }
  return [...map.entries()].map(([key, list]) => ({
    key,
    title: list[0].title, // newest naming wins
    runs: list,
    best: Math.max(...list.map((r) => r.overall)),
    trend: [...list].reverse().map((r) => r.overall),
  }));
}

/** Local calendar day (YYYY-MM-DD) of an ISO date. */
function dayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Consecutive practice days ending today (or yesterday — practicing daily at
 * 9pm shouldn't read as a broken streak at 8am). 0 when the streak is broken.
 */
export function streakDays(runs: PracticeRun[], now: Date = new Date()): number {
  if (runs.length === 0) return 0;
  const days = new Set(runs.map((r) => dayOf(r.date)));
  const cursor = new Date(now);
  // Anchor on today, else yesterday.
  if (!days.has(dayOf(cursor.toISOString()))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!days.has(dayOf(cursor.toISOString()))) return 0;
  }
  let streak = 0;
  while (days.has(dayOf(cursor.toISOString()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/** Tiny unique-enough id without pulling a dependency. */
export function runId(date: string, key: string, overall: number): string {
  return `${date}|${key}|${overall}`;
}

/** Tally green/yellow/red/missing from any per-note grade list (rest/null skipped). */
export function countGrades(grades: (string | null | undefined)[]): GradeCounts {
  const c: GradeCounts = { green: 0, yellow: 0, red: 0, missing: 0 };
  for (const g of grades) {
    if (g === "green" || g === "yellow" || g === "red" || g === "missing") c[g] += 1;
  }
  return c;
}
