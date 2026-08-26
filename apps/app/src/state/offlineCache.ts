/**
 * Durable tier for the resource cache — what makes a class readable with no
 * connection.
 *
 * state/resourceCache keeps server payloads in a module-scope Map so a re-opened
 * tab paints instantly, but that Map dies with the process. So a phone that had a
 * class fully loaded yesterday showed NOTHING today until the server answered:
 * open the app on the bus and Classes was an empty grid with "check the server
 * address in Settings" under it, and a class opened to "Can't reach the practice
 * server".
 *
 * This is the second tier. Any resource the hook marks `persist` is also written
 * to disk, and a cold start hydrates from disk whether or not the network answers
 * — so the class list, a class's stream/classwork/people, the gradebook and the
 * feedback threads all stay readable offline, the way Google Classroom keeps what
 * you have already seen (not necessarily up to date, but there).
 *
 * Storage tier mirrors state/useDownloads: on a device we write real files
 * (@capacitor/filesystem, Directory.Data) because WKWebView's Cache Storage is
 * evictable and silently loses entries — exactly the bug that made "Save offline"
 * unreliable on iOS. On the web we fall back to a dedicated Cache-Storage bucket.
 *
 * ACCOUNT-SCOPED, in both tiers: entries live under a folder (native) or URL path
 * segment (web) derived from the signed-in username, so a shared device can never
 * paint one account's classes — join codes included — for the next person. That's
 * the rule state/accountScope enforces for practice data, applied to cached server
 * data. Sign-out drops that account's whole folder (clearCache → clearPersisted).
 *
 * Degrades to a quiet no-op wherever neither tier is available (older webview,
 * insecure context, unit tests) — the in-memory tier still covers the session.
 */
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { accountScope } from "./accountScope.ts";

const CACHE = "tentacle-resource-v1";
const FS_ROOT = "tentacle-resource";
const native = Capacitor.isNativePlatform();

/**
 * Cap stored resources per account, trimmed oldest-first. One class costs a
 * handful of entries (detail, students, grades, then progress + a feedback thread
 * per assignment opened), so this holds a teacher's full set of classes with room
 * to spare. A ClassroomDetail carries every member's avatar as a data URL, so a
 * 60-student orchestra class is megabytes — worth a real bound.
 */
const MAX_ENTRIES = 200;

/** One persisted resource: the payload plus when it was fetched, so a rehydrated
 *  entry keeps its true age and the UI can say how out of date it is. */
export interface PersistedEntry<T> {
  data: T;
  ts: number;
}

/** Deterministic, filesystem-safe name for an arbitrary string (djb2) — the same
 *  trick useDownloads uses so writer and reader agree without a lookup table. */
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** The active account's folder. Anonymous gets its own, so signed-out browsing
 *  never mixes with an account's cache. */
function ownerDir(owner: string | null): string {
  return `${FS_ROOT}/u${hash(owner ?? "")}`;
}

function filePath(key: string, owner: string | null): string {
  return `${ownerDir(owner)}/${hash(key)}.json`;
}

/** Cache Storage keys must be URLs; the owner owns a path segment so a different
 *  account simply misses rather than reading someone else's copy. */
function requestKey(key: string, owner: string | null): string {
  return `https://resource.cache/u${hash(owner ?? "")}/${encodeURIComponent(key)}`;
}

async function bucket(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE);
  } catch {
    return null;
  }
}

/** Shape-check a blob off disk so a truncated/garbled entry falls through to the
 *  network instead of painting a half-parsed class. */
function asEntry<T>(parsed: unknown): PersistedEntry<T> | null {
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as PersistedEntry<T>).ts !== "number" ||
    (parsed as PersistedEntry<T>).data === undefined
  ) {
    return null;
  }
  return parsed as PersistedEntry<T>;
}

export async function readPersisted<T>(key: string): Promise<PersistedEntry<T> | null> {
  const owner = accountScope.owner();
  if (native) {
    try {
      const r = await Filesystem.readFile({
        path: filePath(key, owner),
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      return typeof r.data === "string" ? asEntry<T>(JSON.parse(r.data)) : null;
    } catch {
      return null; // not cached / unreadable
    }
  }
  const store = await bucket();
  if (!store) return null;
  try {
    const res = await store.match(requestKey(key, owner));
    return res ? asEntry<T>(await res.json()) : null;
  } catch {
    return null;
  }
}

export async function writePersisted<T>(key: string, data: T, ts: number): Promise<void> {
  const owner = accountScope.owner();
  const body = JSON.stringify({ data, ts } satisfies PersistedEntry<T>);
  if (native) {
    try {
      await Filesystem.writeFile({
        path: filePath(key, owner),
        data: body,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
        recursive: true,
      });
    } catch {
      return; // out of space / unwritable — the in-memory tier still covers this session
    }
    void trimNative(owner);
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    await store.put(
      requestKey(key, owner),
      new Response(body, { headers: { "Content-Type": "application/json" } }),
    );
    // keys() preserves insertion order, so the front is the oldest.
    const keys = await store.keys();
    if (keys.length > MAX_ENTRIES) {
      await Promise.all(keys.slice(0, keys.length - MAX_ENTRIES).map((k) => store.delete(k)));
    }
    // Ask WebKit not to evict what we just wrote (guarded: `navigator` is absent
    // under the node test runner).
    if (typeof navigator !== "undefined") void navigator.storage?.persist?.();
  } catch {
    /* quota exceeded / unsupported — the in-memory tier still covers this session */
  }
}

/** Drop the oldest files once an account's folder outgrows the cap. Best-effort:
 *  a failure here only means the cache is bigger than intended. */
async function trimNative(owner: string | null): Promise<void> {
  try {
    const { files } = await Filesystem.readdir({
      path: ownerDir(owner),
      directory: Directory.Data,
    });
    if (files.length <= MAX_ENTRIES) return;
    const oldest = [...files]
      .sort((a, b) => (a.mtime ?? 0) - (b.mtime ?? 0))
      .slice(0, files.length - MAX_ENTRIES);
    await Promise.all(
      oldest.map((f) =>
        Filesystem.deleteFile({
          path: `${ownerDir(owner)}/${f.name}`,
          directory: Directory.Data,
        }).catch(() => undefined),
      ),
    );
  } catch {
    /* folder missing or unreadable — nothing to trim */
  }
}

/**
 * Follow a username change: move the account's cache folder to the new name.
 *
 * The folder name is derived from the username (`ownerDir`), so a rename otherwise
 * strands it — unreadable by the renamed account (its cache looks empty) and invisible
 * to the sign-out purge, which only ever asks for the CURRENT name. What is left behind
 * is a class roster and its join code, i.e. other people's data, resident on the device
 * for ever with nothing able to reach it.
 *
 * Moving rather than dropping keeps the class readable offline across a rename. When the
 * move can't be done (destination already there, folder missing) the old copy is deleted
 * instead: losing a cache is fine, leaving it behind is not.
 */
export async function renamePersisted(from: string, to: string): Promise<void> {
  if (!from || !to || from === to) return;
  if (native) {
    try {
      await Filesystem.rename({
        from: ownerDir(from),
        to: ownerDir(to),
        directory: Directory.Data,
        toDirectory: Directory.Data,
      });
    } catch {
      await clearPersisted(from); // couldn't move it — it must not survive under the old name
    }
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    // requestKey with an empty key is exactly the account's URL prefix.
    const oldPrefix = requestKey("", from);
    const newPrefix = requestKey("", to);
    for (const req of await store.keys()) {
      if (!req.url.startsWith(oldPrefix)) continue;
      const res = await store.match(req);
      if (res) await store.put(newPrefix + req.url.slice(oldPrefix.length), res);
      await store.delete(req);
    }
  } catch {
    /* unsupported / racing another tab — the rename just leaves the cache cold */
  }
}

/**
 * Erase persisted resources. Given a username, only that account's folder goes
 * (sign-out); given nothing, every account's does. Never throws — a failed purge
 * must not break signing out.
 */
export async function clearPersisted(owner?: string | null): Promise<void> {
  if (native) {
    try {
      await Filesystem.rmdir({
        path: owner === undefined ? FS_ROOT : ownerDir(owner),
        directory: Directory.Data,
        recursive: true,
      });
    } catch {
      /* already gone */
    }
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    const keys = await store.keys();
    const prefix = owner === undefined ? null : `https://resource.cache/u${hash(owner ?? "")}/`;
    await Promise.all(
      keys.filter((k) => prefix === null || k.url.startsWith(prefix)).map((k) => store.delete(k)),
    );
  } catch {
    /* unsupported / racing another tab — nothing to do */
  }
}
