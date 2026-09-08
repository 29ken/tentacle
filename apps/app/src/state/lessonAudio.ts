/**
 * Lesson audio blob store (IndexedDB).
 *
 * The lessons list (state/lessons.ts) persists only transcript + summary text to
 * localStorage — a whole recording is far too large for that quota, and
 * localStorage is string-only. The raw audio lives here in IndexedDB, keyed by
 * lesson id, so the detail view can play it back and tap-to-jump through the
 * transcript (the signature "tap a moment, hear it" flow).
 *
 * Best-effort: if IndexedDB is unavailable (private mode, older WebView, tests)
 * every call degrades to a no-op / null and the UI simply hides the player. The
 * one exception is `saveLessonAudio`, which reports a failed write rather than
 * swallowing it — see its own comment for why silence there was a lost lesson.
 */

const DB_NAME = "tentacle-lessons";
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

/**
 * Store (or replace) a lesson's recording. Resolves once the write has actually
 * landed, and REJECTS when it has not.
 *
 * This is the one call in the module that may not degrade quietly. Every other one
 * answers a question — "is there audio for this lesson?" — where "no" is a fine
 * answer and the UI just hides the player. This one is a promise the app then makes
 * to the player: the pending marker written after it says "You have an unfinished
 * lesson … 70.0 MB" and offers a Finish processing button. While a quota abort
 * resolved like a success, the marker was written for audio that was never stored,
 * so the retry the card advertised could only ever answer "That recording is no
 * longer on this device" — and a 60-minute lesson cannot be re-recorded. Rejecting
 * lets the caller keep the in-memory blob and transcribe from it instead of
 * promising a retry that cannot work.
 */
export async function saveLessonAudio(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  if (!db) throw new Error("lesson audio storage is unavailable");
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error("lesson audio could not be stored"));
      try {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put({ blob, mime: blob.type } as StoredAudio, id);
        tx.oncomplete = () => resolve();
        // A quota refusal arrives as an abort, not as a throw, which is exactly
        // why this used to look like a successful save from the outside.
        tx.onerror = fail;
        tx.onabort = fail;
      } catch {
        fail();
      }
    });
  } finally {
    db.close();
  }
}

/** Read a lesson's recording, or null if none was stored / storage is off. */
export async function loadLessonAudio(id: string): Promise<Blob | null> {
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

/** Drop one lesson's recording (called when the lesson is deleted). */
export async function deleteLessonAudio(id: string): Promise<void> {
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

/** Best-effort GC: drop any stored audio whose lesson is no longer in the list.
 *  The list is capped (MAX_LESSONS) and account-scoped, so when an old lesson
 *  falls off the front its audio would otherwise orphan in IndexedDB forever. */
export async function pruneLessonAudio(keepIds: string[]): Promise<void> {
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
