import type { LibraryScore } from "../api/client.ts";
import type { RepertoireItem } from "../api/community.ts";
import { canStore } from "../state/canStore.ts";

/**
 * A localStorage snapshot of the two SERVER-backed library slices — MusicXML imports
 * and saved repertoire — so the "score" tiles paint on the very first render.
 *
 * WHY THIS EXISTS. The local scan slice (useImports) hydrates synchronously from
 * localStorage, so scans are in the doc list on the first paint. The score slices,
 * by contrast, start empty and only fill after a ~2s network round-trip (listImports
 * + community.repertoire), so scores used to pop in seconds after the scans they sit
 * beside. Persisting the last-known result here — and seeding it back synchronously in
 * useLibraryDocs' state initializer — gives scores the same instant appearance, then
 * the live fetch revalidates in the background (stale-while-revalidate). It is the same
 * shape as the in-memory resourceCache, but persisted so it also survives a cold start
 * (and the shell's per-tab remount re-reads it on every Library open).
 *
 * KEYED PER USER. Two accounts on one device have different libraries, so the cache is
 * namespaced by username; a signed-out session reads nothing. The payload is
 * non-sensitive title/composer metadata (the same class already persisted in the
 * profile blob and the scans list), so it is left in place on sign-out — the per-user
 * key is what keeps one account from seeing another's titles.
 */
export interface CachedServerDocs {
  imports: LibraryScore[];
  repertoire: RepertoireItem[];
}

const KEY_PREFIX = "tentacle.library.serverDocs.v1:";

const keyFor = (username: string): string => `${KEY_PREFIX}${username}`;

/** Last-known server docs for this user, or null if none cached / storage unusable. */
export function loadCachedServerDocs(username: string | null): CachedServerDocs | null {
  if (!username || !canStore()) return null;
  try {
    const raw = localStorage.getItem(keyFor(username));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedServerDocs> | null;
    if (!parsed) return null;
    // Tolerate a partial/older payload rather than throwing the whole cache away.
    return {
      imports: Array.isArray(parsed.imports) ? parsed.imports : [],
      repertoire: Array.isArray(parsed.repertoire) ? parsed.repertoire : [],
    };
  } catch {
    return null;
  }
}

/** Persist the freshly-fetched server docs so the next Library open paints instantly. */
export function saveCachedServerDocs(username: string | null, docs: CachedServerDocs): void {
  if (!username || !canStore()) return;
  try {
    localStorage.setItem(keyFor(username), JSON.stringify(docs));
  } catch {
    /* storage full/unavailable — the next open just falls back to the network fetch */
  }
}

/** Forget a user's cached docs (e.g. sign-out on a shared device). */
export function clearCachedServerDocs(username: string | null): void {
  if (!username || !canStore()) return;
  try {
    localStorage.removeItem(keyFor(username));
  } catch {
    /* ignore */
  }
}
