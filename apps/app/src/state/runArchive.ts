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
import { mergeRunCopies, withDeepScore, type DeepScore, type PracticeRun } from "./history.ts";

const DB_NAME = "tentacle-history";
const STORE = "runs";
const OWNER_DATE_INDEX = "by_owner_date";
const VERSION = 1;

/** A run as stored: the run itself plus the account that owns it. */
export interface ArchivedRun extends PracticeRun {
  /** Username owning this row; "" for the anonymous (signed-out) scope. */
  _owner: string;
}

/** The signed-out scope's owner. Rows are keyed by [owner, id], and "" is a key
 *  like any other — so the anonymous pile has to be erased and re-keyed by NAME,
 *  never by "whatever scope is active", which by then is the account. */
export const ANON_OWNER = "";

/** Rows are keyed by [owner, id] so two accounts can hold the same run id. */
function ownerKey(): string {
  try {
    return accountScope.owner() ?? ANON_OWNER;
  } catch {
    return ANON_OWNER;
  }
}

/**
 * Which of two copies of the same run to keep.
 *
 * The working set strips `detail` from runs older than MAX_DETAILED, so a
 * re-archive after a sync/merge would otherwise *erase* detail the archive
 * already holds — turning the archive into the same lossy list it exists to
 * outlive. Detail is therefore never downgraded: a copy that has it always
 * wins over one that doesn't. The player's `note` rides the same rule (it can
 * reach the archive from a device that has it and be re-fed by one that
 * doesn't) — hence the shared history.mergeRunCopies. `incoming` is the fresher
 * copy, so it is the base and the archive only fills in what it dropped.
 */
export function preferRicher(stored: PracticeRun, incoming: PracticeRun): PracticeRun {
  return mergeRunCopies(incoming, stored);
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
 * Set (or clear) one archived run's note.
 *
 * This deliberately does NOT go through archiveRuns: that path never downgrades
 * a stored copy (preferRicher), which is right for data the grader produced but
 * would make *clearing* a note impossible — the archive would keep handing the
 * old text back. A note is an explicit edit by the player to one specific run,
 * so it gets a read-modify-write that says exactly that.
 *
 * A run with no archived row (IndexedDB was unavailable when it was recorded)
 * is left alone rather than resurrected, so the archive never gains a row that
 * skipped the normal recording path.
 */
export async function annotateArchivedRun(id: string, note: string | undefined): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const owner = ownerKey();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const get = store.get([owner, id]);
      get.onsuccess = () => {
        const stored = get.result as ArchivedRun | undefined;
        if (!stored) return;
        const { note: _drop, ...rest } = stored;
        try {
          store.put(note ? { ...rest, note } : rest);
        } catch {
          /* a failed write must not abort the transaction */
        }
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

/**
 * Supersede one archived run's score with the server deep report's.
 *
 * Read-modify-write for the same reason as the note: this rewrites a field the
 * grader already wrote, and archiveRuns' preferRicher would keep handing the
 * quick score back. The archive is the copy that outlives the display cap, so
 * it must learn the better number too — otherwise paging an old run back in
 * would resurrect the score the full report replaced.
 *
 * A run with no archived row is left alone rather than resurrected, exactly as
 * annotateArchivedRun leaves it.
 */
export async function refineArchivedRun(id: string, deep: DeepScore): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const owner = ownerKey();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const get = store.get([owner, id]);
      get.onsuccess = () => {
        const stored = get.result as ArchivedRun | undefined;
        if (!stored) return;
        try {
          store.put({ ...withDeepScore(stored, deep), _owner: stored._owner });
        } catch {
          /* a failed write must not abort the transaction */
        }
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

/**
 * Erase one scope's archive — "clear all history" for the active account, the
 * sign-out purge, and dropping the signed-out pile the player just disowned.
 *
 * `owner` is explicit for the last two: both run AFTER the scope has switched, so
 * "the active account" is the wrong answer at exactly the moments this matters.
 * Sign-out asks for the account it just left (the scope is anonymous by then);
 * a discarded claim asks for ANON_OWNER (the scope is already the account).
 */
export async function clearArchive(who: string = ownerKey()): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const owner = who;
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

/**
 * Move a scope's rows to another owner — a username change, and claiming the
 * signed-out pile at sign-in.
 *
 * Re-keying rather than copying-then-clearing is what makes this lossless: the
 * working set is capped at MAX_RUNS, so anything that merged the two lists through
 * the display cache would silently drop run 201 and beyond — the exact loss this
 * archive exists to prevent. It also leaves `from` EMPTY, which is the invariant
 * the anonymous scope depends on: a pile that is claimed must stop being anonymous,
 * or the next signed-out player pages the last one's takes back in.
 *
 * A run id already present under `to` (the same device, both names) keeps the richer
 * of the two copies — the archive's usual rule (see preferRicher).
 */
export async function renameArchiveOwner(from: string, to: string): Promise<void> {
  if (from === to) return;
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const req = store.index(OWNER_DATE_INDEX).openCursor(IDBKeyRange.bound([from, ""], [from, "￿"]));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const { _owner: _drop, ...run } = cursor.value as ArchivedRun;
        // The rows written here carry a different owner, so they fall outside this
        // cursor's range and cannot be re-visited by the same walk.
        const existing = store.get([to, run.id]);
        existing.onsuccess = () => {
          const stored = existing.result as ArchivedRun | undefined;
          const merged = stored ? preferRicher(stored, run as PracticeRun) : (run as PracticeRun);
          try {
            store.put({ ...merged, _owner: to });
          } catch {
            /* one bad row must not abort the rest */
          }
        };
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
