/**
 * Which mark documents the account has NOT acknowledged yet.
 *
 * Sign-out erases this device's copy of an account's marks, on the stated grounds that
 * "the server backup restores it on the next sign-in, so no real data is lost". That was
 * asserted, never checked. A push that never landed — a captive portal, a flaky school
 * wifi, a deploy window, or simply a mark drawn inside the upload's 3s debounce — leaves
 * the device holding the ONLY copy, and the purge then destroyed a whole lesson's
 * markings with no undo and no warning. Marks drawn signed OUT are the worst case: they
 * are never pushed at all, so the account has nothing to restore from.
 *
 * So `markSync` records a document the moment it is queued for upload, clears it when the
 * account acknowledges it, and the purges skip whatever is still listed. What is left
 * behind is addressed to its own owner (markScope.ts), so it is not readable by the next
 * person to sign in — and the anonymous leftovers are exactly what the claim prompt asks
 * about on the next sign-in (state/accountScope.ts).
 *
 * ONE key, a map of owner → score ids, deliberately OUTSIDE the `tentacle.marks.` prefix:
 * `parseMarkKey` and purgeLibrary's sweep both go by that prefix and would otherwise read
 * this bookkeeping as a document — and delete it.
 */
export const PENDING_KEY = "tentacle.marksync.pending.v1";

/** The signed-out device's slot in the map (JSON has no null keys). */
const ANON = "";

const slot = (owner: string | null): string => owner ?? ANON;

/** The slice of localStorage this needs — injectable so it is testable with no DOM,
 *  the same seam markScope/recordings use. */
export type PendingStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

/** localStorage where it exists, an inert stub where it does not (SSR, a node test run). */
const defaultStorage: PendingStorage = {
  getItem: (k) => {
    try {
      return typeof localStorage === "undefined" ? null : localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(k, v);
    } catch {
      /* quota/disabled — the worst case is a purge that takes an unsynced document */
    }
  },
};

/** The stored map, or {} for anything unreadable — this must never throw on a purge path. */
function read(storage: PendingStorage): Record<string, string[]> {
  try {
    const raw = storage.getItem(PENDING_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) out[k] = v.filter((s): s is string => typeof s === "string");
    }
    return out;
  } catch {
    return {};
  }
}

function write(map: Record<string, string[]>, storage: PendingStorage): void {
  for (const k of Object.keys(map)) if (map[k].length === 0) delete map[k];
  storage.setItem(PENDING_KEY, JSON.stringify(map));
}

/** Note that `owner`'s copy of `scoreId` is ahead of the account's. */
export function notePending(
  owner: string | null,
  scoreId: string,
  storage: PendingStorage = defaultStorage,
): void {
  const map = read(storage);
  const ids = map[slot(owner)] ?? [];
  if (ids.includes(scoreId)) return;
  map[slot(owner)] = [...ids, scoreId];
  write(map, storage);
}

/** The account took it: it is backed up, so the purge may have it. */
export function clearPending(
  owner: string | null,
  scoreId: string,
  storage: PendingStorage = defaultStorage,
): void {
  const map = read(storage);
  const ids = map[slot(owner)];
  if (!ids?.includes(scoreId)) return;
  map[slot(owner)] = ids.filter((id) => id !== scoreId);
  write(map, storage);
}

/** The score ids `owner` holds that the account has never acknowledged. */
export function pendingFor(
  owner: string | null,
  storage: PendingStorage = defaultStorage,
): string[] {
  return read(storage)[slot(owner)] ?? [];
}

/** Whether `owner`'s copy of `scoreId` is one the account has never taken. */
export function isPending(
  owner: string | null,
  scoreId: string,
  storage: PendingStorage = defaultStorage,
): boolean {
  return pendingFor(owner, storage).includes(scoreId);
}

/** Follow the documents when they change owner (absorption, a rename): still unsynced,
 *  now under a different account. Unioned, never clobbered, like the documents. */
export function movePending(
  from: string | null,
  to: string | null,
  storage: PendingStorage = defaultStorage,
): void {
  if (from === to) return;
  const map = read(storage);
  const moving = map[slot(from)];
  if (!moving?.length) return;
  delete map[slot(from)];
  map[slot(to)] = [...new Set([...(map[slot(to)] ?? []), ...moving])];
  write(map, storage);
}

/** Stop protecting `owner`'s documents — they are being deleted on purpose (the player
 *  answered "no, it isn't mine", or the account was erased). */
export function forgetPending(
  owner: string | null,
  storage: PendingStorage = defaultStorage,
): void {
  const map = read(storage);
  if (map[slot(owner)] === undefined) return;
  delete map[slot(owner)];
  write(map, storage);
}
