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

/** Lookup results worth showing under the board: players the board doesn't
 *  already list, and never the viewer. */
export function notOnBoard<T extends { username: string; is_me?: boolean }>(
  found: T[],
  board: { username: string }[],
): T[] {
  const listed = new Set(board.map((e) => e.username));
  return found.filter((u) => !u.is_me && !listed.has(u.username));
}
