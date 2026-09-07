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
 * THE ONE EXCEPTION is a mark document the account never acknowledged: "what the
 * account backs up returns on the next sign-in" is the justification for all of
 * this, and it is simply untrue of a push that never landed (offline, a captive
 * portal, a mark drawn inside the upload debounce). Those are left alone — they
 * are addressed to their own owner, so nobody else can read them, and they go up
 * on the next open once there is a network. See annot/markPending.ts.
 *
 * Called from useCommunityAuth.signOut() (lazily, so auth doesn't pull the
 * library into its module graph). Everything is best-effort: a storage tier
 * that's unavailable holds nothing to leak.
 */
import { Directory, Filesystem } from "@capacitor/filesystem";
import { purgeAllMarkFiles, useAnnot } from "./annot/markDoc.ts";
import { isPending } from "./annot/markPending.ts";
import { MARK_KEY_PREFIX, parseMarkKey } from "./annot/markScope.ts";
import { bookmarkKey, useBookmarks } from "./bookmarks.ts";
import { serverDocsKey } from "./libraryCache.ts";
import { planKey } from "./reader/pagePlan.ts";
import { clearAllRecordingAudio } from "./recordingAudio.ts";
import { DIAG_DIR, READER_SESSION_KEY } from "./readerForensics.ts";
import { recordingsKey, useRecordings } from "./recordings.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { useImports } from "../state/useImports.ts";
import { purgeSharedInbox } from "../state/useSharedImport.ts";

/** The library's localStorage footprint: the per-document stores (key-builder
 *  applied to the empty id = the prefix) and the two singletons. NOT here:
 *  tentacle.classparts.v1 (account-scoped — accountScope purges it) and the
 *  shelf/folder keys (also in SCOPED_BASES). Marks ARE account-scoped now
 *  (annot/markScope.ts) and accountScope purges the signed-out account's; the
 *  bare prefix here still takes every owner's copy with the rest of the library,
 *  which is the stricter of the two and what a shared device wants — with one
 *  exception, below: a document the account never acknowledged. */
const PURGE_PREFIXES = [
  recordingsKey(""),
  bookmarkKey(""),
  MARK_KEY_PREFIX,
  // The reader's page ARRANGEMENT — pages deleted, reordered and cropped. Keyed by the
  // scan's content hash like the rest, so a re-import of the same PDF opened as the
  // previous student had arranged it, and Share/Export handed out their arrangement
  // rather than the file (bulkActions.fileForDoc).
  planKey(""),
  // The per-user snapshot of the account's imports and starred repertoire. Namespaced by
  // username, so the next student never saw it — but it is a durable list of what a named
  // minor is studying, and no sign-out or erasure request removed it (libraryCache.ts).
  serverDocsKey(""),
];
const PURGE_KEYS = [
  "tentacle.imports", // useImports LIST_KEY
  // The offline-downloads list (useDownloads LIST_KEY). Device-global like the
  // imports beside it, and it was the one library store nothing swept: the next
  // student's Library listed the previous one's pinned pieces as their own
  // repertoire, and shelfSync's one-time backfill then filed those pieces into
  // the new account's shelf and uploaded them — so they followed the wrong
  // student to their own devices.
  "tentacle.downloads",
  "tentacle.pagecache.index", // pageStore INDEX_KEY
  // The reader's live crash marker. Left behind, the next student's first open reads it
  // and is shown a banner naming the previous student's document (readerForensics.ts).
  READER_SESSION_KEY,
];

/**
 * Which of `allKeys` the purge removes. Pure — testable without a DOM.
 *
 * `keepMark` spares one mark document: the account never took it, so "the server has a
 * copy" — the whole justification for wiping the device's — is not true of it, and this
 * sweep would be the thing that destroyed it (see annot/markPending.ts).
 */
export const libraryKeysToPurge = (
  allKeys: readonly string[],
  keepMark: (owner: string | null, scoreId: string) => boolean = () => false,
): string[] =>
  allKeys.filter((k) => {
    const mark = parseMarkKey(k);
    if (mark) return !keepMark(mark.owner, mark.scoreId);
    return PURGE_KEYS.includes(k) || PURGE_PREFIXES.some((p) => k.startsWith(p));
  });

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
    for (const k of libraryKeysToPurge(Object.keys(localStorage), isPending)) {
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
  await rmdir("tentacle-downloads", Directory.Data); // pinned MusicXML (useDownloads FS_FOLDER)
  // Annotation FS tier (markDoc FS_FOLDER). Not an rmdir of the tree: a document the
  // account never acknowledged has no backup to come back from, so it is swept per owner
  // and the unsynced ones are left where they are.
  await purgeAllMarkFiles();
  await rmdir("tentacle-pages", Directory.LibraryNoCloud); // rendered pages (pageStore FS_FOLDER)
  await rmdir("tentacle-covers", Directory.LibraryNoCloud); // board covers (covers FS_FOLDER)
  // The durable half of the crash forensics: every detected reader kill, with the document's
  // title and its import id. Diagnostic value only while the person who hit it is still the
  // person using the device — after that it is a record of what the last student read.
  await rmdir(DIAG_DIR, Directory.Data);
  try {
    await caches.delete("tentacle-imports-v1"); // web pin bucket (useImports CACHE)
    await caches.delete("tentacle-downloads-v1"); // web pin bucket (useDownloads CACHE)
    await caches.delete("tentacle-covers-v1"); // web cover bucket (covers CACHE)
  } catch {
    /* no Cache Storage here */
  }
  // The score caches: the durable MusicXML bucket (omr/xmlStore) and the in-memory XML +
  // rendered-SVG maps beside it. Same reasoning as the buckets above — they are keyed by
  // URL, not by account, so a class part the signed-out student opened kept rendering with
  // no server check. Lazily imported for the same reason signOut imports this file lazily:
  // the purge must not pull OSMD into its chunk.
  try {
    const { clearScoreCaches } = await import("../omr/ScoreView.tsx");
    clearScoreCaches();
  } catch {
    /* the reader was never loaded — nothing cached to clear */
  }
  // The live stores may still hold what was just purged — point them at nothing,
  // so the next open() reloads from (now empty) storage instead of trusting a
  // stale "already open" id.
  useImports.setState({ list: [] });
  useDownloads.setState({ list: [] });
  useRecordings.setState({ scoreId: null, list: [] });
  useBookmarks.setState({ scoreId: null, pages: [] });
  useAnnot.setState({ scoreId: null });
}
