/**
 * Performance-recording blob store (IndexedDB).
 *
 * The per-score recording LIST (title, date, duration — see recordings.ts) is a
 * handful of fields per take and lives in localStorage, so it is already on disk
 * when the reader is backgrounded. The audio itself is far too large for
 * localStorage's string-only quota, so each take's bytes live here in IndexedDB,
 * keyed by the TAKE'S own id (one score has many takes — so this is not keyed by
 * the score, unlike bookmarks/annotations).
 *
 * Mirrors state/lessonAudio.ts on purpose, down to the best-effort contract: if
 * IndexedDB is unavailable (private mode, an old WebView, a node test run) every
 * call degrades to a no-op / null and the panel simply can't play a take back.
 * A separate database (`tentacle-recordings`) so a lessons prune never touches a
 * performance take and vice-versa.
 */

const DB_NAME = "tentacle-recordings";
const STORE = "audio";
const VERSION = 1;

interface StoredAudio {
  blob: Blob;
  mime: string;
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
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

/** Store (or replace) a take's audio. Resolves once written; swallows any quota /
 *  transaction error so a failed save never breaks the record flow. */
export async function saveRecordingAudio(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ blob, mime: blob.type } as StoredAudio, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

/** Read a take's audio, or null if none was stored / storage is off. */
export async function loadRecordingAudio(id: string): Promise<Blob | null> {
  const db = await openDb();
  if (!db) return null;
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => {
        const v = req.result as StoredAudio | undefined;
        resolve(v?.blob ?? null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();
  return blob;
}

/** Drop one take's audio (called when the user deletes the recording). */
export async function deleteRecordingAudio(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

/** Drop EVERY stored take's audio — the sign-out purge (see purgeLibrary.ts).
 *  The take lists that reference these blobs are wiped in the same sweep, so
 *  nothing is left pointing at nothing. */
export async function clearAllRecordingAudio(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

/** Best-effort GC: drop any stored audio whose take id is not in `keepIds`.
 *  `keepIds` must be the union of EVERY score's take ids — this store is shared
 *  across all scores, so pruning to a single score's ids would delete the rest.
 *  Not called on the hot path; here for a future "clean up deleted scores" sweep. */
export async function pruneRecordingAudio(keepIds: string[]): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const keep = new Set(keepIds);
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        for (const k of req.result as IDBValidKey[]) {
          if (typeof k === "string" && !keep.has(k)) store.delete(k);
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
