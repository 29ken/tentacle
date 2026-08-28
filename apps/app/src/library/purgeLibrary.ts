/**
 * Sign-out purge of the library's DEVICE-GLOBAL stores.
 *
 * Everything here is keyed by file CONTENT HASH, deliberately account-agnostic
 * so a re-import inherits its recordings, bookmarks and markings (see
 * state/useImports). Right on a personal device — but those keys survive
 * sign-out, so on a shared school iPad the next student's Library listed the
 * previous one's tiles, and one tap played their practice audio or opened a
 * teacher's class-private part. The hash keys can't be re-scoped per account
 * without orphaning every existing user's data, so sign-out wipes the lot
 * instead — the same trade accountScope.clearAccount makes: on-device copies
 * die, and what the account backs up (the shelf, mark sync) returns on the
 * next sign-in. Practice takes and imported PDF bytes are device-only, so they
 * are genuinely gone — which is the point: on a shared device they must not
 * outlive the person who made them.
 *
 * Called from useCommunityAuth.signOut() (lazily, so auth doesn't pull the
 * library into its module graph). Everything is best-effort: a storage tier
 * that's unavailable holds nothing to leak.
 */
import { Directory, Filesystem } from "@capacitor/filesystem";
import { useAnnot } from "./annot/markDoc.ts";
import { MARK_KEY_PREFIX } from "./annot/markScope.ts";
import { bookmarkKey, useBookmarks } from "./bookmarks.ts";
import { clearAllRecordingAudio } from "./recordingAudio.ts";
import { recordingsKey, useRecordings } from "./recordings.ts";
import { useImports } from "../state/useImports.ts";
import { purgeSharedInbox } from "../state/useSharedImport.ts";

/** The library's localStorage footprint: the per-document stores (key-builder
 *  applied to the empty id = the prefix) and the two singletons. NOT here:
 *  tentacle.classparts.v1 (account-scoped — accountScope purges it) and the
 *  shelf/folder keys (also in SCOPED_BASES). Marks ARE account-scoped now
 *  (annot/markScope.ts) and accountScope purges the signed-out account's; the
 *  bare prefix here still takes every owner's copy with the rest of the library,
 *  which is the stricter of the two and what a shared device wants. */
const PURGE_PREFIXES = [recordingsKey(""), bookmarkKey(""), MARK_KEY_PREFIX];
const PURGE_KEYS = [
  "tentacle.imports", // useImports LIST_KEY
  "tentacle.pagecache.index", // pageStore INDEX_KEY
];

/** Which of `allKeys` the purge removes. Pure — testable without a DOM. */
export const libraryKeysToPurge = (allKeys: readonly string[]): string[] =>
  allKeys.filter(
    (k) => PURGE_KEYS.includes(k) || PURGE_PREFIXES.some((p) => k.startsWith(p)),
  );

/** Remove a Filesystem folder that may never have been created. On web the
 *  plugin emulates these in IndexedDB, so the same call clears both platforms. */
const rmdir = async (path: string, directory: Directory): Promise<void> => {
  try {
    await Filesystem.rmdir({ path, directory, recursive: true });
  } catch {
    /* never created, or FS unavailable */
  }
};

export async function purgeLocalLibrary(): Promise<void> {
  try {
    for (const k of libraryKeysToPurge(Object.keys(localStorage))) {
      localStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable — nothing persisted to leak */
  }
  await clearAllRecordingAudio();
  // Files shared INTO the app but not yet imported: the share extension's App Group
  // drop-box and Documents/Inbox. Not keyed by anything — they simply sit there until
  // the next launch drains them, which would have been into the next person's library.
  await purgeSharedInbox();
  await rmdir("tentacle-imports", Directory.Data); // pinned PDFs (useImports FS_FOLDER)
  await rmdir("tentacle-marks", Directory.Data); // annotation FS tier (markDoc FS_FOLDER)
  await rmdir("tentacle-pages", Directory.LibraryNoCloud); // rendered pages (pageStore FS_FOLDER)
  await rmdir("tentacle-covers", Directory.LibraryNoCloud); // board covers (covers FS_FOLDER)
  try {
    await caches.delete("tentacle-imports-v1"); // web pin bucket (useImports CACHE)
    await caches.delete("tentacle-covers-v1"); // web cover bucket (covers CACHE)
  } catch {
    /* no Cache Storage here */
  }
  // The live stores may still hold what was just purged — point them at nothing,
  // so the next open() reloads from (now empty) storage instead of trusting a
  // stale "already open" id.
  useImports.setState({ list: [] });
  useRecordings.setState({ scoreId: null, list: [] });
  useBookmarks.setState({ scoreId: null, pages: [] });
  useAnnot.setState({ scoreId: null });
}
