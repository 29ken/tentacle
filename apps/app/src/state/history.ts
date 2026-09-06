/**
 * Practice history — pure logic (storage-free, fully unit-testable).
 *
 * Every COMPLETED run (live play-along or graded upload) becomes a PracticeRun.
 * The store keeps a bounded list; this module owns the shapes and the math:
 * grouping per piece, score trends, and the practice streak.
 */

import type { NoteResult, ReportAnalysis } from "../api/client.ts";

export type RunKind = "live" | "upload";

export interface GradeCounts {
  green: number;
  yellow: number;
  red: number;
  missing: number;
}

/**
 * Everything needed to re-show a run's annotated sheet + feedback later, from
 * history. `notes` are server-style results (live runs synthesize them — see
 * live/liveReport.ts). The sheet itself comes from ONE of:
 *  - `sheetKey`: MusicXML kept client-side in the sheet store (own uploads, scales)
 *  - `sheetUrl`: API-relative MusicXML path (library / built-in pieces)
 */
export interface RunDetail {
  notes: NoteResult[];
  /** Server take-level analysis + coaching (graded uploads only). */
  analysis?: ReportAnalysis | null;
  warnings?: string[];
  sheetKey?: string;
  sheetUrl?: string;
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
  /** The run's score of record — always the best estimate available, which for a
   *  live take means the on-device number until the server's deep report
   *  supersedes it (see withDeepScore). */
  overall: number;
  /** The on-device score this live run was FIRST recorded with, kept only once
   *  the deep report has superseded it. Absent on a run that was never refined —
   *  which is every upload and every live take whose full report was not
   *  fetched. Its presence is what lets history say the number MOVED instead of
   *  silently rewriting what the player was shown. */
  quickOverall?: number;
  pitch?: number | null;
  rhythm?: number | null;
  /** Version + content-hash of the effective grader config that produced this
   *  score (scoring/grade graderStamp) — lets grader changes segment/invalidate
   *  old results. Absent on runs recorded before stamping existed. */
  graderVersion?: number;
  graderHash?: string;
  grades: GradeCounts;
  /** The player's own note on this session — prefilled from the run's own
   *  numbers (history/runNote.ts) and then edited. Optional so runs persisted
   *  before notes existed load unchanged. */
  note?: string;
  /** Per-note results + sheet reference for the history detail view. */
  detail?: RunDetail;
}

/**
 * Character cap on a session note. localStorage is ~5 MB and already shared
 * with the stored sheets (SHEET_BUDGET) and the run list itself; at MAX_RUNS
 * this bounds notes' share at ~56 KB, noise next to one stored sheet. It is
 * also about as long as a useful remark about a single take.
 */
export const NOTE_MAX_CHARS = 280;

/** Normalize an edited note for storage: trimmed, capped, and `undefined` when
 *  empty — clearing a note puts the run back in the shape it had before notes
 *  existed rather than persisting an empty string. */
export function clampNote(raw: string): string | undefined {
  const text = raw.trim().slice(0, NOTE_MAX_CHARS).trim();
  return text.length > 0 ? text : undefined;
}

/** Set or clear a run's note. Clearing deletes the key rather than assigning
 *  `undefined`, so an in-memory copy matches what round-trips through JSON. */
export function withNote(run: PracticeRun, note: string | undefined): PracticeRun {
  const { note: _drop, ...rest } = run;
  return note ? { ...rest, note } : rest;
}

/** The scores a server deep report carries, as they supersede a live run's. */
export interface DeepScore {
  overall: number;
  pitch?: number | null;
  rhythm?: number | null;
}

/**
 * Supersede a live run's on-device score with the server deep report's.
 *
 * Both engines grade the SAME take, but the deep one grades the recording
 * offline with the whole take in hand, so its number is the better estimate and
 * becomes the run's `overall` — the one history shows, the one the class server
 * is told about, the one the player is told is theirs. Anything less would show
 * one number and file another.
 *
 * The first score survives as `quickOverall`, and re-refining never overwrites
 * it (idempotent), so "87, refined to 79" stays tellable however many times a
 * report is re-fetched.
 */
export function withDeepScore(run: PracticeRun, deep: DeepScore): PracticeRun {
  const out: PracticeRun = {
    ...run,
    quickOverall: run.quickOverall ?? run.overall,
    overall: Math.min(100, Math.max(0, Math.round(deep.overall))),
  };
  // Only assign the components the report actually carries: writing `undefined`
  // over a value would differ from what round-trips through JSON.
  if (deep.pitch != null) out.pitch = deep.pitch;
  if (deep.rhythm != null) out.rhythm = deep.rhythm;
  return out;
}

/**
 * Combine two copies of the same run: `base` is the copy of record, but
 * anything only `other` still carries is grafted back onto it. Three fields need
 * this, and all are lost-forever bugs if they don't get it:
 *  - `detail` — the display cache strips it past MAX_DETAILED, so a trimmed
 *    copy must never overwrite one that kept it.
 *  - `note` — the one field a run gains *after* it was recorded, so a device
 *    (or an account backup) that predates the note must not erase it. The price
 *    of that rule is that deleting a note on one device can be undone by a merge
 *    with a device still holding it; resurrecting writing beats destroying it.
 *  - the deep-report refinement (`quickOverall` + the scores it superseded) —
 *    gained after recording exactly like a note, so a copy that predates the
 *    full report must not drag the score back to the quick one.
 */
export function mergeRunCopies(base: PracticeRun, other: PracticeRun): PracticeRun {
  let out = base;
  if (!out.detail && other.detail) out = { ...out, detail: other.detail };
  if (!out.note && other.note) out = { ...out, note: other.note };
  if (out.quickOverall == null && other.quickOverall != null) {
    // `out` still holds the quick score as `overall`, which is precisely what
    // withDeepScore banks — so this replays the refinement onto the base copy.
    out = withDeepScore(out, { overall: other.overall, pitch: other.pitch, rhythm: other.rhythm });
  }
  return out;
}

export const MAX_RUNS = 200;

/**
 * Newest runs that keep their full per-note detail. Older runs keep only the
 * aggregates — a detail can be hundreds of notes, and 200 of those would blow
 * the localStorage quota that also holds the stored sheets.
 */
export const MAX_DETAILED = 50;

/** Prepend a run, enforcing the cap (newest first) and the detail window. */
export function addRun(runs: PracticeRun[], run: PracticeRun): PracticeRun[] {
  return [run, ...runs]
    .slice(0, MAX_RUNS)
    .map((r, i) => (i < MAX_DETAILED || r.detail == null ? r : { ...r, detail: undefined }));
}

/**
 * Union two run lists by id (newest first), enforcing the same cap + detail
 * window as addRun. Used when merging a device's history with the account's
 * backup on sign-in: nothing is lost, and a run kept on both sides keeps the
 * richest copy of every field that can differ between devices (per-note detail
 * and the player's note — see mergeRunCopies).
 */
export function mergeRuns(a: PracticeRun[], b: PracticeRun[]): PracticeRun[] {
  const byId = new Map<string, PracticeRun>();
  for (const r of [...a, ...b]) {
    const seen = byId.get(r.id);
    byId.set(r.id, seen ? mergeRunCopies(seen, r) : r);
  }
  return [...byId.values()]
    .sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0))
    .slice(0, MAX_RUNS)
    .map((r, i) => (i < MAX_DETAILED || r.detail == null ? r : { ...r, detail: undefined }));
}

/** Strip a report's notes to what the history detail view renders (the
 *  per-note `metrics` blob is by far the heaviest field and is never shown). */
export function slimNotes(notes: NoteResult[]): NoteResult[] {
  return notes.map(({ metrics: _metrics, ...keep }) => keep);
}

export interface StoredSheet {
  xml: string;
  /** ISO save time — eviction drops the least recently saved first. */
  at: string;
}

/** Piece key → its MusicXML, kept so history can re-render annotated sheets
 *  for pieces that only ever existed client-side (own uploads, scales). */
export type SheetMap = Record<string, StoredSheet>;

/** Total character budget across all stored sheets (localStorage is ~5 MB
 *  per origin and the run list lives there too). */
export const SHEET_BUDGET = 1_500_000;

/** Store a sheet, evicting the oldest others until the budget fits. A sheet
 *  too big for the whole budget is not stored (it must not evict everything). */
export function putSheet(
  sheets: SheetMap,
  key: string,
  xml: string,
  at: string,
  budget = SHEET_BUDGET,
): SheetMap {
  if (xml.length > budget) return sheets;
  const next: SheetMap = { ...sheets, [key]: { xml, at } };
  let total = Object.values(next).reduce((sum, s) => sum + s.xml.length, 0);
  const evictable = Object.entries(next)
    .filter(([k]) => k !== key)
    .sort((a, b) => a[1].at.localeCompare(b[1].at));
  for (const [k, s] of evictable) {
    if (total <= budget) break;
    delete next[k];
    total -= s.xml.length;
  }
  return next;
}

/** Drop sheets no remaining run references (after a delete or cap eviction). */
export function pruneSheets(runs: PracticeRun[], sheets: SheetMap): SheetMap {
  const used = new Set(runs.map((r) => r.detail?.sheetKey).filter(Boolean));
  const keys = Object.keys(sheets);
  if (keys.every((k) => used.has(k))) return sheets;
  return Object.fromEntries(keys.filter((k) => used.has(k)).map((k) => [k, sheets[k]]));
}

/**
 * Union two sheet maps (newest save wins per key), then evict the oldest until
 * the total fits the budget — the merge counterpart to putSheet, used when
 * combining a device's stored sheets with the account's backup on sign-in.
 */
export function mergeSheets(a: SheetMap, b: SheetMap, budget = SHEET_BUDGET): SheetMap {
  const merged: SheetMap = { ...a };
  for (const [k, s] of Object.entries(b)) {
    const cur = merged[k];
    if (!cur || s.at > cur.at) merged[k] = s;
  }
  let total = Object.values(merged).reduce((sum, s) => sum + s.xml.length, 0);
  if (total <= budget) return merged;
  for (const [k, s] of Object.entries(merged).sort((x, y) => x[1].at.localeCompare(y[1].at))) {
    if (total <= budget) break;
    delete merged[k];
    total -= s.xml.length;
  }
  return merged;
}

export interface PieceGroup {
  key: string;
  title: string;
  runs: PracticeRun[]; // newest first
  /** Runs of this piece ON RECORD — the archive's count when it has one, so the
   *  take count doesn't stop climbing at the display cap like `runs.length`. */
  totalRuns: number;
  /** Best score on record: the archive's, which outlives the display cap. */
  best: number;
  /** Chronological score trend, oldest → newest, e.g. [72, 81, 88]. */
  trend: number[];
  /** Chronological intonation-lean trend in cents (+sharp/−flat), oldest → newest;
   *  null for runs that kept no per-note detail to derive it from. */
  tendencyTrend: (number | null)[];
  /** The measure that keeps coming back as this piece's weakest, if any. */
  trouble: TroubleSpot | null;
  /** Distinct tempos (bpm, ascending) this piece was cleared at — its ladder. */
  tempoLadder: number[];
  /** Measure-level movement between the two most recent graded takes. */
  measureDiff: MeasureDelta[];
}

/** How one weakest-list measure moved between a piece's two most recent graded takes. */
export interface MeasureDelta {
  measure: number;
  /** cleared = left the weakest list; new = entered it. */
  kind: "cleared" | "improved" | "slipped" | "new";
  from: number | null; // intonation credit /100 in the earlier take
  to: number | null; // …and in the latest
}

const MEASURE_NOISE = 5; // credit points a measure must move to be worth reporting

/** Take-over-take movement of the weakest measures between a piece's two most
 *  recent graded takes ("measure 12 improved 58 → 76"). Both sides come from the
 *  report's weakest-measure subset, so "cleared" means the measure left that
 *  list — relative progress, not a guarantee it is now perfect. */
export function measureDiff(runs: PracticeRun[]): MeasureDelta[] {
  const graded = runs.filter((r) => (r.detail?.analysis?.weakest_measures?.length ?? 0) > 0);
  if (graded.length < 2) return [];
  const byMeasure = (r: PracticeRun) =>
    new Map((r.detail?.analysis?.weakest_measures ?? []).map((w) => [w.measure, w.score]));
  const latest = byMeasure(graded[0]); // runs are newest-first
  const prev = byMeasure(graded[1]);
  const out: MeasureDelta[] = [];
  for (const [m, from] of prev) {
    const to = latest.get(m);
    if (to == null) out.push({ measure: m, kind: "cleared", from, to: null });
    else if (to - from >= MEASURE_NOISE) out.push({ measure: m, kind: "improved", from, to });
    else if (from - to >= MEASURE_NOISE) out.push({ measure: m, kind: "slipped", from, to });
  }
  for (const [m, to] of latest) {
    if (!prev.has(m)) out.push({ measure: m, kind: "new", from: null, to });
  }
  return out.sort((a, b) => a.measure - b.measure);
}

/** A measure that recurs at the bottom of a piece's graded takes. */
export interface TroubleSpot {
  measure: number;
  /** Graded takes whose weakest-measure set included it. */
  hits: number;
  /** Graded takes that carried measure data at all. */
  reports: number;
  /** Average intonation credit (/100) it scored when it appeared. */
  avgScore: number;
}

/** The measure that keeps coming back as a piece's weakest across graded takes
 *  (the server's per-report `weakest_measures`) — a recurrence no single report
 *  can show. Needs the same measure at the bottom of ≥2 reports (once is noise);
 *  most hits wins, ties break toward the worse average score. */
export function troubleSpot(runs: PracticeRun[]): TroubleSpot | null {
  const stats = new Map<number, { hits: number; total: number }>();
  let reports = 0;
  for (const r of runs) {
    const weak = r.detail?.analysis?.weakest_measures;
    if (!weak || weak.length === 0) continue;
    reports += 1;
    for (const w of weak) {
      const s = stats.get(w.measure) ?? { hits: 0, total: 0 };
      s.hits += 1;
      s.total += w.score;
      stats.set(w.measure, s);
    }
  }
  let best: TroubleSpot | null = null;
  for (const [measure, s] of stats) {
    if (s.hits < 2) continue;
    const spot = { measure, hits: s.hits, reports, avgScore: s.total / s.hits };
    if (!best || spot.hits > best.hits || (spot.hits === best.hits && spot.avgScore < best.avgScore))
      best = spot;
  }
  return best;
}

/** A run's average intonation lean in cents (+ sharp, − flat), or null when it kept
 *  no per-note detail. Uploads carry the server's pitch_tendency_cents; other runs
 *  average the graded notes' signed cents. Surfacing this — a signal the grader
 *  already computes and then discarded — lets a player watch their pitch trend to 0. */
export function runTendency(run: PracticeRun): number | null {
  const a = run.detail?.analysis?.pitch_tendency_cents;
  if (a != null) return Math.round(a * 10) / 10;
  const cents = (run.detail?.notes ?? [])
    .map((n) => n.cents_off)
    .filter((c): c is number => c != null);
  if (cents.length === 0) return null;
  return Math.round((cents.reduce((s, c) => s + c, 0) / cents.length) * 10) / 10;
}

/** Score at/above which a tempo counts as "cleared" on the ladder. */
export const TEMPO_CLEAR = 85;

/**
 * What the uncapped archive (state/runArchive) knows about one piece, as a
 * handful of numbers.
 *
 * The run list this module's other functions take is the DISPLAY CACHE — capped
 * at MAX_RUNS — so a personal best silently reset once a player passed 200 runs:
 * the run that set it had been trimmed out and `Math.max` over what was left
 * simply produced a smaller number. Rescanning the archive instead is exactly
 * what the caps exist to avoid (every archived run carries its per-note detail),
 * so the archive keeps this index alongside the runs and the bests are read from
 * it. Everything here is a floor the cache is maxed against, never a
 * replacement — an unavailable archive (private mode, older WebView) leaves an
 * empty map and the cache answers on its own, exactly as before.
 */
export interface PieceBests {
  key: string;
  /** Newest naming seen for the piece, same rule groupByPiece follows. */
  title: string;
  /** Best `overall` across every archived run of this piece. */
  best: number;
  /** Fastest tempo it was CLEARED at (bpm at score ≥ TEMPO_CLEAR); null when
   *  no archived run of it cleared with a tempo attached. */
  bestTempo: number | null;
  /** Archived runs of this piece. */
  runs: number;
  /** ISO date of its newest archived run. */
  lastAt: string;
}

/** Piece key → its archived bests. */
export type PieceBestsMap = Record<string, PieceBests>;

/**
 * Fold one run into a piece's bests row.
 *
 * Every field but `runs` is monotone, so replaying a run only ever re-asserts
 * what is already there. `runs` is not, which is why the archive folds a run
 * exactly once — when its row is first written — and recomputes the whole row
 * from scratch whenever a run is deleted or rescored.
 */
export function foldBests(prev: PieceBests | undefined, run: PracticeRun): PieceBests {
  const cleared = run.bpm != null && run.overall >= TEMPO_CLEAR ? run.bpm : null;
  if (!prev) {
    return {
      key: run.key,
      title: run.title,
      best: run.overall,
      bestTempo: cleared,
      runs: 1,
      lastAt: run.date,
    };
  }
  const newer = run.date > prev.lastAt;
  return {
    key: prev.key,
    title: newer ? run.title : prev.title, // newest naming wins, as in groupByPiece
    best: Math.max(prev.best, run.overall),
    bestTempo:
      cleared == null ? prev.bestTempo : Math.max(prev.bestTempo ?? cleared, cleared),
    runs: prev.runs + 1,
    lastAt: newer ? run.date : prev.lastAt,
  };
}

/** The piece's tempo ladder: every distinct metronome tempo it was cleared at
 *  (score ≥ TEMPO_CLEAR with a bpm attached), slowest first — the self-selected
 *  difficulty ramp a fixed score can't show.
 *
 *  `archivedTop` is the fastest tempo the ARCHIVE has this piece cleared at (see
 *  PieceBests). The archive keeps one number, not the whole ladder, so a rung
 *  that has aged out of the display cache reappears only as the top of the
 *  ladder — which is the rung the UI reads ("up to 120 bpm"). */
export function tempoLadder(runs: PracticeRun[], archivedTop: number | null = null): number[] {
  const bpms = new Set<number>();
  for (const r of runs) if (r.bpm != null && r.overall >= TEMPO_CLEAR) bpms.add(r.bpm);
  if (archivedTop != null) bpms.add(archivedTop);
  return [...bpms].sort((a, b) => a - b);
}

/**
 * Group runs per piece, most recently practiced piece first.
 *
 * `bests` is the archive's per-piece index (state/runArchive.listPieceBests).
 * The counted-over-time figures — best score, take count, the top of the tempo
 * ladder — are maxed against it, so they keep meaning "on record" rather than
 * "in the last MAX_RUNS runs". Everything else here is a reading of the recent
 * takes themselves (trends, trouble spots, measure movement) and stays on the
 * cache: those need the run bodies, which is precisely what must not be scanned.
 * Omit `bests` and the result is what it always was.
 */
export function groupByPiece(runs: PracticeRun[], bests: PieceBestsMap = {}): PieceGroup[] {
  const map = new Map<string, PracticeRun[]>();
  for (const r of runs) {
    const list = map.get(r.key) ?? [];
    list.push(r);
    map.set(r.key, list);
  }
  return [...map.entries()].map(([key, list]) => {
    const onRecord = bests[key];
    return {
      key,
      title: list[0].title, // newest naming wins
      runs: list,
      totalRuns: Math.max(list.length, onRecord?.runs ?? 0),
      best: Math.max(...list.map((r) => r.overall), onRecord?.best ?? 0),
      trend: [...list].reverse().map((r) => r.overall),
      tendencyTrend: [...list].reverse().map(runTendency),
      trouble: troubleSpot(list),
      tempoLadder: tempoLadder(list, onRecord?.bestTempo ?? null),
      measureDiff: measureDiff(list),
    };
  });
}

/** Local calendar day (YYYY-MM-DD) of an ISO date. */
export const CONSISTENCY_DAYS = 14;

/** Quality-weighted consistency over the last CONSISTENCY_DAYS: each day
 *  contributes its best score (a day off contributes 0), averaged — so showing
 *  up matters, and playing well matters more than merely showing up (a
 *  day-streak can't tell those apart). Null when the window has no runs. */
export function consistency(
  runs: PracticeRun[],
  now: Date = new Date(),
): { score: number; activeDays: number } | null {
  let sum = 0;
  let activeDays = 0;
  for (let i = 0; i < CONSISTENCY_DAYS; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const day = dayOf(d.toISOString());
    let best = 0;
    for (const r of runs) if (dayOf(r.date) === day && r.overall > best) best = r.overall;
    if (best > 0) activeDays += 1;
    sum += best;
  }
  if (activeDays === 0) return null;
  return { score: Math.round(sum / CONSISTENCY_DAYS), activeDays };
}

export function dayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Shared empty set so the common (freeze-free) streak call allocates nothing. */
const NO_FROZEN: ReadonlySet<string> = new Set();

/** Local calendar month (YYYY-MM) of an ISO date — the freeze grant cadence. */
export function monthOf(iso: string): string {
  return dayOf(iso).slice(0, 7);
}

/**
 * The most recent day (YYYY-MM-DD) that has a run, or "" when there are none.
 *
 * This is the stable identity of a broken streak: the gap after it widens with
 * every day that passes, but the day the streak ended does not. A declined
 * restore offer is remembered by this day, so "no thanks" sticks instead of
 * being re-asked tomorrow with a one-day-longer gap.
 */
export function lastPracticedDay(runs: PracticeRun[]): string {
  let out = "";
  for (const r of runs) {
    const d = dayOf(r.date);
    if (d > out) out = d;
  }
  return out;
}

/**
 * Consecutive practice days ending today (or yesterday — practicing daily at
 * 9pm shouldn't read as a broken streak at 8am). 0 when the streak is broken.
 *
 * `frozen` is the set of YYYY-MM-DD days a streak-freeze has protected: those
 * days bridge the streak (it doesn't break across them) but, since you didn't
 * actually practice, they don't add to the count — matching the genre's
 * "freeze keeps the flame, doesn't grow it" convention.
 */
export function streakDays(
  runs: PracticeRun[],
  now: Date = new Date(),
  frozen: ReadonlySet<string> = NO_FROZEN,
): number {
  if (runs.length === 0) return 0;
  const days = new Set(runs.map((r) => dayOf(r.date)));
  const has = (d: string) => days.has(d) || frozen.has(d);
  const cursor = new Date(now);
  // Anchor on today, else yesterday (either practiced or frozen counts).
  if (!has(dayOf(cursor.toISOString()))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!has(dayOf(cursor.toISOString()))) return 0;
  }
  let streak = 0;
  while (has(dayOf(cursor.toISOString()))) {
    if (days.has(dayOf(cursor.toISOString()))) streak += 1; // frozen days bridge, don't count
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/** Don't walk back further than this looking for the gap before a streak. */
const MAX_FREEZE_GAP = 7;

/**
 * The run of missed calendar days immediately before today, back to the most
 * recent practiced/frozen day. Today is never "missed" — it can still be
 * practiced — so the walk starts at yesterday. Most-recent-first (yesterday
 * first); empty when yesterday was practiced/frozen or there are no runs.
 */
export function missedDays(
  runs: PracticeRun[],
  now: Date = new Date(),
  frozen: ReadonlySet<string> = NO_FROZEN,
): string[] {
  if (runs.length === 0) return [];
  const days = new Set(runs.map((r) => dayOf(r.date)));
  const has = (d: string) => days.has(d) || frozen.has(d);
  const out: string[] = [];
  const cursor = new Date(now);
  cursor.setDate(cursor.getDate() - 1);
  while (!has(dayOf(cursor.toISOString())) && out.length <= MAX_FREEZE_GAP) {
    out.push(dayOf(cursor.toISOString()));
    cursor.setDate(cursor.getDate() - 1);
  }
  return out;
}

/** Local Date for a YYYY-MM-DD day key, at midday so a DST shift can't slide it
 *  onto the day either side. */
function dayDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12);
}

/**
 * The day the broken streak ENDED: the last day practiced before the gap, or ""
 * when nothing is broken.
 *
 * Not simply lastPracticedDay — practising today moves that to today, which
 * would both rename the streak the player is being asked about and hand a
 * declined offer a fresh identity, so "let it go" would come undone the moment
 * they played a scale. Measured from the gap instead, it holds still.
 */
export function streakEndedOn(
  runs: PracticeRun[],
  frozen: ReadonlySet<string> = NO_FROZEN,
  now: Date = new Date(),
): string {
  const gap = missedDays(runs, now, frozen);
  if (gap.length === 0) return "";
  const before = dayDate(gap[gap.length - 1]); // oldest missed day…
  before.setDate(before.getDate() - 1); // …and the day before it was practiced
  return dayOf(before.toISOString());
}

/**
 * The streak that BROKE: consecutive practice days counted up to the day it
 * ended, never up to today.
 *
 * Measured at today it would fold today's own practice into a streak that
 * ended before the gap, and the offer would then change shape during the day —
 * a single day correctly ignored at breakfast becomes a "2-day streak" the
 * moment a scale is graded, so the prompt springs up in the middle of
 * practising instead of on the way in. Anchored at the day it ended it reads
 * the same all day, which is what lets the prompt belong to arriving (see
 * quests/StreakRestorePrompt).
 */
export function brokenStreak(
  runs: PracticeRun[],
  frozen: ReadonlySet<string> = NO_FROZEN,
  now: Date = new Date(),
): number {
  const ended = streakEndedOn(runs, frozen, now);
  return ended ? streakDays(runs, dayDate(ended), frozen) : 0;
}

/**
 * Which missed days a restore would cover, given the freezes on hand. Returns
 * [] when there's nothing worth saving: practiced recently (no gap), no real
 * streak behind the gap (< 2 days), or the gap is wider than the freezes
 * available — a partial bridge can't save the streak, so spending freezes on
 * it would just waste them.
 *
 * One freeze buys one missed day, so the bank has to cover the whole gap: a
 * single freeze answers a one-day slip, and only a full bank (3) reaches a
 * three-day absence.
 */
export function planFreezes(
  runs: PracticeRun[],
  frozen: ReadonlySet<string>,
  freezesAvailable: number,
  now: Date = new Date(),
): string[] {
  if (freezesAvailable <= 0) return [];
  const gap = missedDays(runs, now, frozen);
  if (gap.length === 0 || gap.length > freezesAvailable || gap.length > MAX_FREEZE_GAP) return [];
  // Measured at the day the streak ENDED, never at today — see brokenStreak.
  if (brokenStreak(runs, frozen, now) < 2) return []; // a 1-day "streak" isn't worth a freeze
  return gap;
}

/** A streak the player can buy back, and what it would cost. */
export interface RestoreOffer {
  /** Missed days the freezes would cover, yesterday-first. One freeze each. */
  days: string[];
  /** The streak that survives if the offer is taken. */
  streak: number;
  /** The streak that broke — measured up to `anchor`, so it doesn't move when
   *  the player practises today. This is the number the prompt says out loud. */
  broke: number;
  /** Day the broken streak ended — the offer's stable identity (see
   *  streakEndedOn), so a decline can be remembered. */
  anchor: string;
}

/**
 * The restore the player would be offered right now, or null when there's
 * nothing to offer. Pure, so the prompt and the tests agree on the rules and
 * planFreezes stays the single place that decides what a freeze can save.
 */
export function restoreOffer(
  runs: PracticeRun[],
  frozen: ReadonlySet<string>,
  freezesAvailable: number,
  now: Date = new Date(),
): RestoreOffer | null {
  const days = planFreezes(runs, frozen, freezesAvailable, now);
  if (days.length === 0) return null;
  const bridged = new Set([...frozen, ...days]);
  return {
    days,
    streak: streakDays(runs, now, bridged),
    broke: brokenStreak(runs, frozen, now),
    anchor: streakEndedOn(runs, frozen, now),
  };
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
