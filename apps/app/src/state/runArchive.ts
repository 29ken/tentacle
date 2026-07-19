/**
 * Permanent archive of every practice run (IndexedDB).
 *
 * WHY THIS EXISTS. The live history store (state/useHistory) is a *display
 * cache*: localStorage is ~5 MB and shared with the stored sheets, so it keeps
 * only MAX_RUNS (200) runs and per-note detail for the newest MAX_DETAILED (50).
 * Those caps are enforced again on every sync merge (history.mergeRuns), so the
 * account backup faithfully mirrors a trimmed list — run 201 was dropped from
 * the device *and* from the backup, permanently, with nothing to recover from.
 *
 * The fix is to stop conflating "what the history screen shows" with "what
 * happened". This module is the second one: append-only, uncapped, and written
 * to on every path that records or merges a run. IndexedDB is used because its
 * quota is orders of magnitude larger than localStorage's and it stores
 * structured values (no JSON round-trip of every note).
 *
 * Best-effort, exactly like state/lessonAudio: if IndexedDB is unavailable
 * (private mode, older WebView, tests) every call degrades to a no-op or an
 * empty result, and the app behaves as it did before.
 *
 * ACCOUNT SCOPING is part of the primary key, not a filter bolted on top: a
 * shared device must never surface one account's runs to the next person to
 * sign in.
 */
import { accountScope } from "./accountScope.ts";
import type { PracticeRun } from "./history.ts";

const DB_NAME = "tentacle-history";
const STORE = "runs";
const OWNER_DATE_INDEX = "by_owner_date";
const VERSION = 1;

/** A run as stored: the run itself plus the account that owns it. */
export interface ArchivedRun extends PracticeRun {
  /** Username owning this row; "" for the anonymous (signed-out) scope. */
  _owner: string;
}

/** Rows are keyed by [owner, id] so two accounts can hold the same run id. */
function ownerKey(): string {
  try {
    return accountScope.owner() ?? "";
  } catch {
    return "";
  }
}

/**
 * Which of two copies of the same run to keep.
 *
 * The working set strips `detail` from runs older than MAX_DETAILED, so a
 * re-archive after a sync/merge would otherwise *erase* detail the archive
 * already holds — turning the archive into the same lossy list it exists to
 * outlive. Detail is therefore never downgraded: a copy that has it always
 * wins over one that doesn't.
 */
export function preferRicher(stored: PracticeRun, incoming: PracticeRun): PracticeRun {
  if (stored.detail && !incoming.detail) return { ...incoming, detail: stored.detail };
  return incoming;
}

function factory(): IDBFactory | null {
  try {
    return typeof indexedDB !== "undefined" ? indexedDB : null;
  } catch {
    return null;
  }
}

function openDb(): Promise<IDBDatabase | null> {
  const idb = factory();
  if (!idb) return Promise.resolve(null);
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(DB_NAME, VERSION);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: ["_owner", "id"] });
        // Ordered pagination per account: newest-first cursors and "older than
        // this date" ranges both come off this one compound index.
        store.createIndex(OWNER_DATE_INDEX, ["_owner", "date"]);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

/**
 * Add (or refresh) runs in the archive. Called on every path that records or
 * merges a run, BEFORE the display cap is applied, so an evicted run is already
 * safe. Never downgrades stored detail (see preferRicher).
 */
export async function archiveRuns(runs: PracticeRun[]): Promise<void> {
  if (runs.length === 0) return;
  const db = await openDb();
  if (!db) return;
  const owner = ownerKey();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const run of runs) {
        const get = store.get([owner, run.id]);
        get.onsuccess = () => {
          const stored = get.result as ArchivedRun | undefined;
          const merged = stored ? preferRicher(stored, run) : run;
          try {
            store.put({ ...merged, _owner: owner });
          } catch {
            /* one bad row must not abort the rest */
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

/**
 * Archived runs for the active account, newest first.
 *
 * `before` takes an ISO date and returns only runs strictly older than it —
 * the history screen pages backwards through the archive by passing the date
 * of the oldest row it is already showing.
 */
export async function listArchivedRuns(
  opts: { before?: string; limit?: number } = {},
): Promise<PracticeRun[]> {
  const { before, limit = 50 } = opts;
  const db = await openDb();
  if (!db) return [];
  const owner = ownerKey();
  const out = await new Promise<PracticeRun[]>((resolve) => {
    const rows: PracticeRun[] = [];
    try {
      const tx = db.transaction(STORE, "readonly");
      const index = tx.objectStore(STORE).index(OWNER_DATE_INDEX);
      // Upper bound is exclusive when `before` is given, so the row the caller
      // is already showing isn't returned again.
      const range = IDBKeyRange.bound(
        [owner, ""],
        [owner, before ?? "￿"],
        false,
        before != null,
      );
      const req = index.openCursor(range, "prev"); // newest first
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor || rows.length >= limit) {
          resolve(rows);
          return;
        }
        const { _owner: _drop, ...run } = cursor.value as ArchivedRun;
        rows.push(run as PracticeRun);
        cursor.continue();
      };
      req.onerror = () => resolve(rows);
    } catch {
      resolve(rows);
    }
  });
  db.close();
  return out;
}

/** How many runs the archive holds for the active account. */
export async function countArchivedRuns(): Promise<number> {
  const db = await openDb();
  if (!db) return 0;
  const owner = ownerKey();
  const n = await new Promise<number>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readonly");
      const index = tx.objectStore(STORE).index(OWNER_DATE_INDEX);
      const req = index.count(IDBKeyRange.bound([owner, ""], [owner, "￿"]));
      req.onsuccess = () => resolve(req.result ?? 0);
      req.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
  db.close();
  return n;
}

/**
 * Forget one run. Deleting a run is an explicit act by the player, so it must
 * erase the archived copy too — an archive that resurrects deleted takes would
 * be a privacy bug, not a feature.
 */
export async function deleteArchivedRun(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const owner = ownerKey();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete([owner, id]);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

/** Erase the active account's archive ("clear all history", sign-out purge). */
export async function clearArchive(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const owner = ownerKey();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const index = tx.objectStore(STORE).index(OWNER_DATE_INDEX);
      const req = index.openCursor(IDBKeyRange.bound([owner, ""], [owner, "￿"]));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}
