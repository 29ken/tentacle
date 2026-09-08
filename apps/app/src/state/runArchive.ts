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
import {
  foldBests,
  mergeRunCopies,
  withDeepScore,
  type DeepScore,
  type PieceBests,
  type PieceBestsMap,
  type PracticeRun,
} from "./history.ts";

const DB_NAME = "tentacle-history";
const STORE = "runs";
const BESTS = "bests";
const OWNER_DATE_INDEX = "by_owner_date";
const OWNER_KEY_INDEX = "by_owner_key";
const VERSION = 2;

/** A run as stored: the run itself plus the account that owns it. */
export interface ArchivedRun extends PracticeRun {
  /** Username owning this row; "" for the anonymous (signed-out) scope. */
  _owner: string;
}

/** A bests row as stored: the piece summary plus the account that owns it. */
interface StoredBests extends PieceBests {
  _owner: string;
}

/**
 * How many archived runs the one-time bests backfill reads.
 *
 * Building the index for an archive that predates it is the only place anything
 * reads run BODIES in bulk, and a body carries the take's per-note detail — the
 * cost the caps exist to avoid. So it is bounded, runs once (its output is
 * persisted), and takes the NEWEST runs, which are the ones a best is likely to
 * sit in. Every run recorded after the backfill is folded in as it is archived,
 * so the index is exact from that point on; only a player who already had more
 * than this many archived runs keeps a best from beyond it out of the picture,
 * and even then the answer is ten times better than the 200-run display cache.
 */
const BACKFILL_MAX_RUNS = 2000;

/** The signed-out scope's owner. Rows are keyed by [owner, id], and "" is a key
 *  like any other — so the anonymous pile has to be erased and re-keyed by NAME,
 *  never by "whatever scope is active", which by then is the account. */
export const ANON_OWNER = "";

/**
 * Rows are keyed by [owner, id] so two accounts can hold the same run id.
 *
 * Every entry point below asks this BEFORE it awaits `openDb()`, and that ordering
 * is load-bearing rather than tidy. openDb is not memoised — each call opens the
 * database again — so every read and write has a real async gap in front of it, and
 * the scope can move across that gap: useHistory.record fires `void archiveRuns([run])`
 * and sign-out switches the scope synchronously. Resolved after the await, a run
 * graded seconds before sign-out is filed as ANONYMOUS, which the sign-out purge
 * (addressed to the account by name) then cannot reach — so it is left in the pile
 * the next signed-out person on a shared iPad pages into their own history. The row
 * belongs to whoever was signed in when the caller asked, not to whoever is signed
 * in when IndexedDB gets round to answering.
 */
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
      // v2: the per-piece bests index, and the one index that lets a piece be
      // recomputed without walking the whole archive. Added outside the create
      // block so a v1 database gains them too.
      const runs = req.transaction?.objectStore(STORE);
      if (runs && !runs.indexNames.contains(OWNER_KEY_INDEX)) {
        runs.createIndex(OWNER_KEY_INDEX, ["_owner", "key"]);
      }
      if (!db.objectStoreNames.contains(BESTS)) {
        db.createObjectStore(BESTS, { keyPath: ["_owner", "key"] });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

/**
 * Rebuild one piece's bests row from its archived runs.
 *
 * The fold is monotone, so a run only ever RAISES a best — which means a run
 * that is deleted or rescored downwards cannot be undone incrementally, and the
 * row would keep claiming a score that no longer exists anywhere. Those two
 * paths recompute instead. It is a walk of one piece's rows (the by_owner_key
 * index), not of the archive, and both paths are rare: an explicit delete, and
 * the server's deep report arriving for a take just played.
 */
function recomputePiece(tx: IDBTransaction, owner: string, key: string): void {
  let acc: PieceBests | undefined;
  const runs = tx.objectStore(STORE).index(OWNER_KEY_INDEX);
  const req = runs.openCursor(IDBKeyRange.only([owner, key]));
  req.onsuccess = () => {
    const cursor = req.result;
    if (cursor) {
      acc = foldBests(acc, cursor.value as ArchivedRun);
      cursor.continue();
      return;
    }
    const bests = tx.objectStore(BESTS);
    try {
      if (acc) bests.put({ ...acc, _owner: owner });
      else bests.delete([owner, key]); // last run of the piece went
    } catch {
      /* a failed index write must not abort the run write it follows */
    }
  };
}

/**
 * Add (or refresh) runs in the archive. Called on every path that records or
 * merges a run, BEFORE the display cap is applied, so an evicted run is already
 * safe. Never downgrades stored detail (see preferRicher).
 *
 * A run whose row is NEW is also folded into its piece's bests row — once, which
 * is why the walk is one run at a time rather than a fan-out: two runs of the
 * same piece in one batch would otherwise read the same prior row and one of
 * them would vanish from the count. A run already archived (the sync/merge path
 * re-feeds them constantly) changes nothing in the index.
 */
export async function archiveRuns(runs: PracticeRun[]): Promise<void> {
  if (runs.length === 0) return;
  const owner = ownerKey();
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE, BESTS], "readwrite");
      const store = tx.objectStore(STORE);
      const bests = tx.objectStore(BESTS);
      const step = (i: number): void => {
        if (i >= runs.length) return;
        const run = runs[i];
        const get = store.get([owner, run.id]);
        get.onsuccess = () => {
          const stored = get.result as ArchivedRun | undefined;
          const merged = stored ? preferRicher(stored, run) : run;
          try {
            store.put({ ...merged, _owner: owner });
          } catch {
            /* one bad row must not abort the rest */
          }
          if (stored) {
            step(i + 1); // already counted — the index is unchanged
            return;
          }
          const cur = bests.get([owner, run.key]);
          cur.onsuccess = () => {
            try {
              bests.put({ ...foldBests(cur.result as StoredBests | undefined, run), _owner: owner });
            } catch {
              /* the run is safe either way; the index can be rebuilt */
            }
            step(i + 1);
          };
          cur.onerror = () => step(i + 1);
        };
        get.onerror = () => step(i + 1);
      };
      step(0);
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
 * Every piece's bests for the active account, keyed by piece.
 *
 * This is what the history screens read instead of scanning the archive: one
 * small row per piece, no run bodies. An archive that predates the index (or one
 * whose rows were dropped by a rename) is backfilled here, once — see
 * BACKFILL_MAX_RUNS for what that scan is bounded to.
 */
export async function listPieceBests(): Promise<PieceBestsMap> {
  const owner = ownerKey();
  const db = await openDb();
  if (!db) return {};
  const out = await new Promise<PieceBestsMap>((resolve) => {
    try {
      const tx = db.transaction(BESTS, "readonly");
      const map: PieceBestsMap = {};
      const req = tx
        .objectStore(BESTS)
        .openCursor(IDBKeyRange.bound([owner, ""], [owner, "\uffff"]));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve(map);
          return;
        }
        const { _owner: _drop, ...row } = cursor.value as StoredBests;
        map[row.key] = row;
        cursor.continue();
      };
      req.onerror = () => resolve(map);
    } catch {
      resolve({});
    }
  });
  if (Object.keys(out).length > 0) {
    db.close();
    return out;
  }
  const built = await backfillBests(db, owner);
  db.close();
  return built;
}

/**
 * One-time build of the bests index from an archive recorded before it existed.
 *
 * Newest-first and capped at BACKFILL_MAX_RUNS: this is the only bulk read of
 * run bodies in the app, so it is bounded on purpose rather than left to grow
 * with the archive. The result is persisted, so it happens once per account per
 * device — an empty archive writes nothing and costs an empty cursor.
 */
async function backfillBests(db: IDBDatabase, owner: string): Promise<PieceBestsMap> {
  return new Promise<PieceBestsMap>((resolve) => {
    const map: PieceBestsMap = {};
    try {
      const tx = db.transaction([STORE, BESTS], "readwrite");
      let seen = 0;
      const req = tx
        .objectStore(STORE)
        .index(OWNER_DATE_INDEX)
        .openCursor(IDBKeyRange.bound([owner, ""], [owner, "\uffff"]), "prev");
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor && seen < BACKFILL_MAX_RUNS) {
          const run = cursor.value as ArchivedRun;
          map[run.key] = foldBests(map[run.key], run);
          seen += 1;
          cursor.continue();
          return;
        }
        const bests = tx.objectStore(BESTS);
        for (const row of Object.values(map)) {
          try {
            bests.put({ ...row, _owner: owner });
          } catch {
            /* one bad row must not lose the rest */
          }
        }
      };
      req.onerror = () => resolve(map);
      tx.oncomplete = () => resolve(map);
      tx.onerror = () => resolve(map);
      tx.onabort = () => resolve(map);
    } catch {
      resolve(map);
    }
  });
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
  const owner = ownerKey();
  const db = await openDb();
  if (!db) return [];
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
  const owner = ownerKey();
  const db = await openDb();
  if (!db) return 0;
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
  const owner = ownerKey();
  const db = await openDb();
  if (!db) return;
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
  const owner = ownerKey();
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE, BESTS], "readwrite");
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
        // The deep report often grades the take LOWER than the on-device pass
        // ("87, refined to 79"), and a best that only ever rises would keep
        // claiming the number the report replaced. Rebuild the piece.
        recomputePiece(tx, owner, stored.key);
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
  const owner = ownerKey();
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE, BESTS], "readwrite");
      const store = tx.objectStore(STORE);
      // Read the row first: its piece key is what the bests index has to be
      // rebuilt for, and after the delete there is nothing left to ask.
      const get = store.get([owner, id]);
      get.onsuccess = () => {
        const stored = get.result as ArchivedRun | undefined;
        store.delete([owner, id]);
        // A forgotten run must stop counting towards the piece's best and take
        // count too, or the archive would keep reporting a take the player
        // asked it to forget.
        if (stored) recomputePiece(tx, owner, stored.key);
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
      const tx = db.transaction([STORE, BESTS], "readwrite");
      const index = tx.objectStore(STORE).index(OWNER_DATE_INDEX);
      const req = index.openCursor(IDBKeyRange.bound([owner, ""], [owner, "￿"]));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
      // The bests rows are a summary OF those runs, so they go with them —
      // otherwise a cleared account keeps reporting the scores it just erased.
      dropBests(tx, owner);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

/** Delete one owner's bests rows within an open transaction. */
function dropBests(tx: IDBTransaction, owner: string): void {
  const req = tx.objectStore(BESTS).openCursor(IDBKeyRange.bound([owner, ""], [owner, "￿"]));
  req.onsuccess = () => {
    const cursor = req.result;
    if (!cursor) return;
    cursor.delete();
    cursor.continue();
  };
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
      const tx = db.transaction([STORE, BESTS], "readwrite");
      const store = tx.objectStore(STORE);
      // Both owners' bests rows go: `from` has no runs left to summarise, and
      // `to` now has runs it has never seen. Rebuilding beats re-keying here —
      // the two sides can hold the same run id (the same device, both names),
      // and summing two counts over it would invent a take. The next read
      // backfills `to` from the runs themselves (see listPieceBests).
      dropBests(tx, from);
      dropBests(tx, to);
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
