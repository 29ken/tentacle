/**
 * A tiny stale-while-revalidate cache for server data, kept at module scope so it
 * survives component unmounts.
 *
 * The bottom-nav shell remounts each tab on switch (`<main key={tab}>` in App),
 * which throws away a tab's React state — so the Community and Library tabs used
 * to re-hit the server on every open. This cache lets a reopened tab paint its
 * last data instantly and only call the network when the data has gone stale
 * (older than the TTL) or the user explicitly pulls to refresh.
 */
import { useCallback, useEffect, useRef, useState } from "react";

interface Entry<T> {
  data: T;
  /** When this data was fetched (epoch ms) — drives staleness. */
  ts: number;
}

const store = new Map<string, Entry<unknown>>();

/** Reopening a tab within this window reuses the cache without a network call. */
export const DEFAULT_TTL = 60_000; // 1 minute

/**
 * LRU bound. Keys include one entry per people-search prefix typed and per profile
 * visited, and each cached Profile carries its avatar as a base64 data URL — so an
 * unbounded map grew the heap monotonically for the whole session.
 */
const MAX_ENTRIES = 50;

export function readCache<T>(key: string): Entry<T> | undefined {
  return store.get(key) as Entry<T> | undefined;
}

/** Write fresh data (resets the staleness clock). */
export function writeCache<T>(key: string, data: T): void {
  store.delete(key); // re-insert so Map order tracks recency
  store.set(key, { data, ts: Date.now() });
  if (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
}

/**
 * Replace cached data after a local mutation (a like, a follow, a new comment)
 * while keeping the original age — a local edit shouldn't postpone the next
 * background refresh.
 */
function writeKeepAge<T>(key: string, data: T): void {
  const prev = store.get(key);
  store.set(key, { data, ts: prev ? prev.ts : Date.now() });
}

export function dropCache(key: string): void {
  store.delete(key);
}

/**
 * Wipe every cached resource. MUST be called on sign-out: several keys carry no account
 * identity ("community:classrooms", "community:studios:live", "community:leaderboard:*"),
 * and useCachedResource paints from cache BEFORE it revalidates — so signing in as
 * someone else on the same device briefly showed them the previous user's classroom list,
 * join codes included.
 */
export function clearCache(): void {
  store.clear();
}

/**
 * Whether a cached entry is still fresh enough to show without refetching.
 * Reopening a tab within `ttl` of the last fetch reuses the cache; past it (e.g.
 * the tab went untouched for over a minute) the next open revalidates.
 */
export function isFresh(entry: { ts: number } | undefined, ttl: number, now = Date.now()): boolean {
  return entry !== undefined && now - entry.ts <= ttl;
}

export interface CachedResource<T> {
  /** Last known data — from cache on mount, then kept current. */
  data: T | undefined;
  error: string | null;
  /** First-ever load, with nothing cached to show yet. */
  loading: boolean;
  /** A fetch is in flight while stale data is already on screen (or a manual refresh). */
  refreshing: boolean;
  /** Force a network fetch regardless of staleness (pull-to-refresh). */
  refresh: () => Promise<void>;
  /** Update the data locally (write-through, keeps age) — for optimistic edits. */
  setData: (updater: T | ((prev: T | undefined) => T)) => void;
}

/**
 * Stale-while-revalidate read of a server resource. On (re)mount it hydrates from
 * the module cache immediately, then fetches only if the entry is missing or older
 * than `ttl`. `refresh()` always fetches.
 *
 * `fetcher` is read through a ref, so it needn't be memoized; the effect re-keys on
 * `key` (and `enabled`) only.
 */
export function useCachedResource<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { ttl?: number; enabled?: boolean },
): CachedResource<T> {
  const ttl = options?.ttl ?? DEFAULT_TTL;
  const enabled = options?.enabled ?? true;

  const [data, setDataState] = useState<T | undefined>(() => readCache<T>(key)?.data);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  // Guards a fetch result against a key change mid-flight (and double-fetch in
  // React 18 strict-mode dev remounts).
  const reqRef = useRef(0);

  const doFetch = useCallback(async () => {
    const req = ++reqRef.current;
    setRefreshing(true);
    setError(null);
    try {
      const result = await fetcherRef.current();
      if (reqRef.current !== req) return; // superseded by a newer key/refresh
      writeCache(key, result);
      setDataState(result);
    } catch (e) {
      if (reqRef.current !== req) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (reqRef.current === req) setRefreshing(false);
    }
  }, [key]);

  useEffect(() => {
    if (!enabled) return;
    const entry = readCache<T>(key);
    // Paint whatever we have for this key (it may differ from the last render's key).
    setDataState(entry?.data);
    setError(null);
    if (!isFresh(entry, ttl)) void doFetch();
    // ttl is read once per (re)mount on purpose; key/enabled drive re-runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, doFetch]);

  const setData = useCallback(
    (updater: T | ((prev: T | undefined) => T)) => {
      setDataState((prev) => {
        const next =
          typeof updater === "function" ? (updater as (p: T | undefined) => T)(prev) : updater;
        if (next !== undefined) writeKeepAge(key, next);
        return next;
      });
    },
    [key],
  );

  return {
    data,
    error,
    loading: data === undefined && refreshing,
    refreshing,
    refresh: doFetch,
    setData,
  };
}
