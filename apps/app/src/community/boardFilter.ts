/**
 * The Friends board's one search bar does two things with the same words: it
 * filters the ranked rows (keeping each row's real rank), and — for whoever
 * isn't on the board — it's the lookup that finds a player to follow. These are
 * the pure halves: what a query matches, and who is left for the lookup to add.
 *
 * Matching mirrors the server's search (`GET /users`): a case-insensitive
 * substring of the handle or the display name, with a leading "@" ignored.
 */

export interface Named {
  username: string;
  display_name: string;
}

/** The query as the server sees it: trimmed, no leading "@", lower-cased. */
export function normalizeTerm(q: string): string {
  return q.trim().replace(/^@/, "").toLowerCase();
}

export function matchesPlayer(p: Named, term: string): boolean {
  if (!term) return true;
  return p.username.toLowerCase().includes(term) || p.display_name.toLowerCase().includes(term);
}

export interface RankedRow<T> {
  entry: T;
  /** 1-based position on the FULL board — a filtered row keeps its place. */
  rank: number;
}

/** The board's rows that match `term`, each with the rank it holds on the whole
 *  board. An empty term is the whole board. */
export function filterBoard<T extends Named>(entries: T[], term: string): RankedRow<T>[] {
  const rows = entries.map((entry, i) => ({ entry, rank: i + 1 }));
  return term ? rows.filter((r) => matchesPlayer(r.entry, term)) : rows;
}

/**
 * "All my classes": several class boards as one. A player's weekly minutes are
 * the same number on every board they're on, so the union is exact — dedupe by
 * handle, rank by minutes. A class whose teacher switched its board off simply
 * doesn't contribute; only when every class is off is the merged board off too.
 */
export function mergeBoards<T extends { username: string; minutes: number }>(
  boards: { enabled: boolean; entries: T[] }[],
): { enabled: boolean; entries: T[] } {
  const on = boards.filter((b) => b.enabled);
  if (boards.length > 0 && on.length === 0) return { enabled: false, entries: [] };
  const byHandle = new Map<string, T>();
  for (const b of on) for (const e of b.entries) if (!byHandle.has(e.username)) byHandle.set(e.username, e);
  const entries = [...byHandle.values()].sort(
    (a, b) => b.minutes - a.minutes || a.username.localeCompare(b.username),
  );
  return { enabled: true, entries };
}

/** Lookup results worth showing under the board: players the board doesn't
 *  already list, and never the viewer. */
export function notOnBoard<T extends { username: string; is_me?: boolean }>(
  found: T[],
  board: { username: string }[],
): T[] {
  const listed = new Set(board.map((e) => e.username));
  return found.filter((u) => !u.is_me && !listed.has(u.username));
}
