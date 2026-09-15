/**
 * A tiny stale-while-revalidate cache for server data, kept at module scope so it
 * survives component unmounts.
 *
 * The bottom-nav shell remounts each tab on switch (`<main key={tab}>` in App),
 * which throws away a tab's React state — so the Community and Library tabs used
 * to re-hit the server on every open. This cache lets a reopened tab paint its
 * last data instantly and only call the network when the data has gone stale
 * (older than the TTL) or the user explicitly pulls to refresh.
 *
 * Module scope survives an unmount but not the process, so a resource can opt into
 * a DURABLE second tier (`persist: true`) that also writes to disk — see
 * state/offlineCache. That is what lets the classroom open with no connection:
 * a cold start hydrates from disk and paints the class you already had, instead of
 * an empty grid telling you to check the server address.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  clearPersisted,
  deletePersistedDeep,
  readPersisted,
  writePersisted,
} from "./offlineCache.ts";

interface Entry<T> {
  data: T;
  /** When this data was fetched (epoch ms) — drives staleness. */
  ts: number;
}

const store = new Map<string, Entry<unknown>>();

/**
 * Keys whose data is mirrored to disk. A hook registers its key when mounted with
 * `persist`, so every later write — a refetch OR an optimistic local edit — is
 * written through, and the durable copy never drifts from what's on screen.
 *
 * Deliberately opt-in: the feed and profile caches carry avatars as base64 data
 * URLs and churn constantly, so persisting them would burn disk for data nobody
 * needs offline.
 */
const persistent = new Set<string>();

/** Mark a key durable. Idempotent — the hook calls it on every render with
 *  `persist`, and callers that write through writeCache/setData outside a hook
 *  need the key registered before their first write. */
export function persistKey(key: string): void {
  persistent.add(key);
}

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
  writeAt(key, data, Date.now());
}

/** Write with an explicit age — used when rehydrating from disk, where the entry's
 *  real fetch time must be preserved (a 3-day-old class must not claim to be new). */
function writeAt<T>(key: string, data: T, ts: number): void {
  store.delete(key); // re-insert so Map order tracks recency
  store.set(key, { data, ts });
  if (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  if (persistent.has(key)) void writePersisted(key, data, ts);
}

/**
 * Replace cached data after a local mutation (a like, a follow, a new comment)
 * while keeping the original age — a local edit shouldn't postpone the next
 * background refresh.
 */
function writeKeepAge<T>(key: string, data: T): void {
  const prev = store.get(key);
  const ts = prev ? prev.ts : Date.now();
  store.set(key, { data, ts });
  // Write the edit through to disk too: a comment posted or an assignment ticked
  // off must still be there after a restart, not revert to the pre-edit copy.
  if (persistent.has(key)) void writePersisted(key, data, ts);
}

/** Seed the in-memory tier from the durable one, keeping the entry's real age and
 *  WITHOUT writing back to disk — the bytes came from there. */
function hydrate<T>(key: string, data: T, ts: number): void {
  store.delete(key);
  store.set(key, { data, ts });
  if (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
}

export function dropCache(key: string): void {
  store.delete(key);
}

/**
 * A fetch or a disk read that is in flight when the cache is cleared or a
 * subtree dropped must not write its answer back afterwards.
 *
 * Neither clearing nor dropping can cancel a request already made, and both
 * used to be undone by one: a class list requested under account A that came
 * back after A's sign-out re-entered the emptied store under the same unscoped
 * key, and — because the durable tier names its folder after the CURRENT owner
 * at write time — landed on disk in the anonymous folder as well, which no
 * sign-out ever clears. Student B signing in next painted A's classes and join
 * codes from it and skipped the refetch for the length of the TTL. The disk read
 * that races the revocation of a class had the same shape in the other tier:
 * the 403 dropped the subtree, the Filesystem read landed second, saw an empty
 * store and hydrated the removed class's roster straight back in.
 *
 * So every clear and drop takes a tick, a request notes the tick it started at,
 * and a result is applied only if nothing covering its key has happened since.
 * A counter, not a clock: two events in the same millisecond must still order.
 */
let tick = 0;
/** When the whole store was last cleared. */
let clearedAt = 0;
/** Root → when that subtree was last dropped. */
const droppedAt = new Map<string, number>();

/** The moment a request starts, to hand back to `applyIfCurrent`. */
export function cacheTick(): number {
  return ++tick;
}

/** Has a clear, or a drop covering this key, happened since `since`? */
export function invalidatedSince(key: string, since: number): boolean {
  if (clearedAt > since) return true;
  for (const [root, at] of droppedAt) {
    if (at > since && (key === root || key.startsWith(`${root}:`))) return true;
  }
  return false;
}

/**
 * Forget a key and everything nested under it, in BOTH tiers.
 *
 * What a class that is left, deleted or revoked needs: its roster, join code,
 * gradebook, turn-in rosters and private feedback threads are separate entries
 * under `community:class:<id>`, and dropping the in-memory copy alone leaves the
 * durable one on disk — a class the app said was "deleted for everyone" stayed
 * fully readable offline, for ever, with nothing able to reach it.
 */
export function dropCacheDeep(root: string): void {
  // The ':' boundary matters: class 1 must not take class 12's cache with it.
  const under = (key: string) => key === root || key.startsWith(`${root}:`);
  for (const key of [...store.keys()]) if (under(key)) store.delete(key);
  for (const key of [...persistent]) if (under(key)) persistent.delete(key);
  droppedAt.set(root, ++tick);
  void deletePersistedDeep(root);
}

/**
 * Wipe every cached resource. MUST be called on sign-out: several keys carry no account
 * identity ("community:classrooms", "community:studios:live", "community:leaderboard:*"),
 * and useCachedResource paints from cache BEFORE it revalidates — so signing in as
 * someone else on the same device briefly showed them the previous user's classroom list,
 * join codes included.
 */
export function clearCache(owner?: string | null): void {
  store.clear();
  clearedAt = ++tick;
  droppedAt.clear(); // subsumed: nothing older than the clear can matter now
  // …and the durable tier, or the next account would find the previous one's
  // classes on disk. With a username only that account's copy goes; with no
  // argument, everyone's does.
  void clearPersisted(owner);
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
  /** When `data` was last fetched from the server (epoch ms), undefined if never.
   *  Lets a screen say how old the copy it's showing is instead of implying it's
   *  live — the honest half of reading a class offline. */
  updatedAt: number | undefined;
}

/**
 * Stale-while-revalidate read of a server resource. On (re)mount it hydrates from
 * the module cache immediately, then fetches only if the entry is missing or older
 * than `ttl`. `refresh()` always fetches.
 *
 * `fetcher` is read through a ref, so it needn't be memoized; the effect re-keys on
 * `key` (and `enabled`) only.
 *
 * With `persist`, the resource also gets the durable tier (state/offlineCache): a
 * mount with nothing in memory reads the last copy off disk while it revalidates,
 * so a cold start with no connection shows the data instead of an error.
 */
export function useCachedResource<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { ttl?: number; enabled?: boolean; persist?: boolean },
): CachedResource<T> {
  const ttl = options?.ttl ?? DEFAULT_TTL;
  const enabled = options?.enabled ?? true;
  const persist = options?.persist ?? false;

  // Registered during render, not in an effect: writeCache must already know this
  // key is durable by the time the first fetch or optimistic edit lands. Adding to
  // a Set is idempotent, so a re-render (or strict-mode double render) is harmless.
  if (persist) persistKey(key);

  const [data, setDataState] = useState<T | undefined>(() => readCache<T>(key)?.data);
  const [updatedAt, setUpdatedAt] = useState<number | undefined>(() => readCache<T>(key)?.ts);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  // Guards a fetch result against a key change mid-flight (and double-fetch in
  // React 18 strict-mode dev remounts).
  const reqRef = useRef(0);

  const doFetch = useCallback(async () => {
    const req = ++reqRef.current;
    const startedAt = cacheTick();
    setRefreshing(true);
    setError(null);
    try {
      const result = await fetcherRef.current();
      if (reqRef.current !== req) return; // superseded by a newer key/refresh
      // The cache was cleared (a sign-out) or this subtree dropped (a class
      // revoked) while the request was out: its answer belongs to a session or a
      // membership that is over, and must reach neither tier nor the screen.
      if (invalidatedSince(key, startedAt)) return;
      writeCache(key, result);
      setDataState(result);
      setUpdatedAt(readCache<T>(key)?.ts);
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
    setUpdatedAt(entry?.ts);
    setError(null);
    if (entry) {
      if (!isFresh(entry, ttl)) void doFetch();
      return;
    }
    if (!persist) {
      void doFetch();
      return;
    }
    // Nothing in memory and this resource is durable: read the disk copy and
    // revalidate at the same time, rather than waiting on a network round-trip
    // that may never come back. Whichever answers first wins honestly — the disk
    // copy stands down if the fetch already filled the cache, so a successful
    // refresh is never overwritten by the older bytes it just replaced.
    let cancelled = false;
    const startedAt = cacheTick();
    void readPersisted<T>(key).then((stored) => {
      if (cancelled || !stored || readCache<T>(key)) return;
      // A drop that raced this read (the fetch 403'd first) has already emptied
      // the store — which is exactly what the guard above cannot tell from
      // "nothing cached yet". The disk copy must not put the class back.
      if (invalidatedSince(key, startedAt)) return;
      hydrate(key, stored.data, stored.ts);
      setDataState(stored.data);
      setUpdatedAt(stored.ts);
    });
    void doFetch();
    return () => {
      cancelled = true;
    };
    // ttl is read once per (re)mount on purpose; key/enabled drive re-runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, persist, doFetch]);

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
    updatedAt,
  };
}
