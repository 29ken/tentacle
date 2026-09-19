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
 * THE EXCEPTIONS are what the account never acknowledged: "what the account backs
 * up returns on the next sign-in" is the justification for all of this, and it is
 * simply untrue of a push that never landed (offline, a captive portal, a mark
 * drawn inside the upload debounce, a server refusing every write until a parent
 * consents). A mark document like that is left alone — it is addressed to its own
 * owner, so nobody else can read it, and it goes up on the next open once there is
 * a network (annot/markPending.ts). A SCAN like that is the same problem with a
 * bigger file: the account has its manifest entry, not its pages, and this sweep
 * used to be the thing that destroyed the only copy — a scan imported since the
 * last launch's sweep, one over the auto-upload size, or every scan of an under-13
 * whose uploads are all refused. Sign-out now sets those rows aside under the
 * account's own name (state/useImports `park`), and the purge spares their bytes —
 * AND their page plan, their marks and their takes (keptScans.ts): a scan that came
 * back as bare pages, with the fingerings and the takes gone, was not kept in any
 * sense the player would recognise. Spared FOR THAT ACCOUNT, never in place: the plan
 * and the take list are moved under the account's name when the scan is parked
 * (scanHold.ts), because the hash they hang off is a hash of the file, shared by the
 * next student who imports the same part — and a take list left under it was her
 * practice audio in his panel. They wait, invisible to every other account, until the
 * same account signs back in and the sweep finally sends them; once the account holds
 * a scan the next sign-out parks nothing for it and all of this is purgeable again.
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
import { keptScans, type KeptScans } from "./keptScans.ts";
import { serverDocsKey } from "./libraryCache.ts";
import { planKey } from "./reader/pagePlan.ts";
import { clearAllRecordingAudio, pruneRecordingAudio } from "./recordingAudio.ts";
import { DIAG_DIR, READER_SESSION_KEY } from "./readerForensics.ts";
import { parseRecordings, recordingsKey, useRecordings } from "./recordings.ts";
import { heldRecordingsKey, parseHeldKey } from "./scanHold.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { purgePinnedExcept, useImports } from "../state/useImports.ts";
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
 * The library's Cache Storage footprint — every bucket a library store opens on the WEB tier.
 *
 * On iOS/Android these are never written (each store branches on `Capacitor.isNativePlatform()`
 * and goes to the Filesystem instead, which the rmdirs below take), so this list only ever
 * matters in a browser — which is exactly the tier a shared machine is: a school Chromebook,
 * a lab desktop, a borrowed laptop.
 *
 * The page-image bucket has to be here even though its INDEX is a localStorage key that is
 * already swept: `pageStore.listStored` enumerates the bucket's own keys rather than the index,
 * so a full-resolution JPEG of every page the last student read stays both readable from
 * devtools and re-servable to the reader — the sign-out purge is meaningless if the pixels of
 * the document survive it. Keep this in step with each store's own `CACHE` constant.
 */
const PURGE_CACHES = [
  "tentacle-imports-v1", // useImports CACHE — pinned PDF bytes
  "tentacle-downloads-v1", // useDownloads CACHE — pinned MusicXML
  "tentacle-covers-v1", // covers CACHE — board cover thumbnails
  "tentacle-pages-v1", // pageStore CACHE — rendered page images
];

/** Nothing kept — the shape `libraryKeysToPurge` takes when no scan waits. */
const KEEP_NONE: KeptScans = { ids: new Set(), byOwner: new Map(), keeps: () => false };

/**
 * Which of `allKeys` the purge removes. Pure — testable without a DOM.
 *
 * `keepMark` spares one mark document: the account never took it, so "the server has a
 * copy" — the whole justification for wiping the device's — is not true of it, and this
 * sweep would be the thing that destroyed it (see annot/markPending.ts).
 *
 * `kept` spares a scan the account never took, in every store that hangs off its hash —
 * and only the copy ADDRESSED TO THAT ACCOUNT: its marks (annot/markScope.ts), and the
 * take list and page plan parking moved under its name (scanHold.ts). The device's own
 * keys for the same hash — the bare `tentacle.recordings.<id>` and `tentacle.pageplan.<id>`
 * — are always swept, whoever parked what: they belong to whichever account holds the
 * scan now, and a copy spared there would meet the next student who imports the same
 * file. A held copy whose owner no longer has the scan parked is an orphan and goes too.
 * The held lists are what make the audio reachable — `purgeLocalLibrary` reads the ids
 * out of them before pruning the blobs.
 */
export const libraryKeysToPurge = (
  allKeys: readonly string[],
  keepMark: (owner: string | null, scoreId: string) => boolean = () => false,
  kept: KeptScans = KEEP_NONE,
): string[] =>
  allKeys.filter((k) => {
    const mark = parseMarkKey(k);
    if (mark) return !keepMark(mark.owner, mark.scoreId) && !kept.keeps(mark.owner, mark.scoreId);
    const held = parseHeldKey(k);
    if (held) return !kept.keeps(held.owner, held.scanId);
    return PURGE_KEYS.includes(k) || PURGE_PREFIXES.some((p) => k.startsWith(p));
  });

/**
 * The take ids in the lists held for the kept scans, per owner — the audio the prune
 * below must leave. The device's own list for a kept hash is NOT read: whatever is in
 * it is the current holder's, purged with the rest. Pure over the storage reader, so
 * the rule that a kept scan keeps its owner's takes is testable without IndexedDB. A
 * list that will not parse keeps nothing: the blobs are then unreachable anyway.
 */
export const keptTakeIds = (
  kept: Pick<KeptScans, "byOwner">,
  read: (key: string) => string | null,
): string[] => {
  const ids: string[] = [];
  for (const [owner, scanIds] of kept.byOwner) {
    for (const scanId of scanIds) {
      for (const take of parseRecordings(read(heldRecordingsKey(owner, scanId)))) ids.push(take.id);
    }
  }
  return ids;
};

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
  // What the sign-out set aside — read ONCE, before anything is removed, because the
  // take ids the audio prune needs live in the very keys the sweep is about to filter.
  const kept = keptScans();
  const spared = kept.ids;
  let keepAudio: string[] = [];
  try {
    if (spared.size) keepAudio = keptTakeIds(kept, (k) => localStorage.getItem(k));
    for (const k of libraryKeysToPurge(Object.keys(localStorage), isPending, kept)) {
      localStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable — nothing persisted to leak */
  }
  // The take audio (recordingAudio, IndexedDB) is keyed by take id across every score, so
  // a kept scan's takes can only be spared by pruning around them; with nothing kept the
  // whole store goes, as before.
  if (keepAudio.length) await pruneRecordingAudio(keepAudio);
  else await clearAllRecordingAudio();
  // Files shared INTO the app but not yet imported: the share extension's App Group
  // drop-box and Documents/Inbox. Not keyed by anything — they simply sit there until
  // the next launch drains them, which would have been into the next person's library.
  await purgeSharedInbox();
  // Pinned PDFs (useImports FS_FOLDER / CACHE). The folder goes wholesale unless an
  // account left scans behind that only this device holds — any account's, not just
  // the one signing out, since the folder is shared — in which case everything BUT
  // those goes. See the header.
  if (spared.size) await purgePinnedExcept(spared);
  else await rmdir("tentacle-imports", Directory.Data);
  await rmdir("tentacle-downloads", Directory.Data); // pinned MusicXML (useDownloads FS_FOLDER)
  // Annotation FS tier (markDoc FS_FOLDER). Not an rmdir of the tree: a document the
  // account never acknowledged has no backup to come back from, so it is swept per owner
  // and the unsynced ones — and the kept scans' — are left where they are.
  await purgeAllMarkFiles(kept.keeps);
  await rmdir("tentacle-pages", Directory.LibraryNoCloud); // rendered pages (pageStore FS_FOLDER)
  await rmdir("tentacle-covers", Directory.LibraryNoCloud); // board covers (covers FS_FOLDER)
  // The durable half of the crash forensics: every detected reader kill, with the document's
  // title and its import id. Diagnostic value only while the person who hit it is still the
  // person using the device — after that it is a record of what the last student read.
  await rmdir(DIAG_DIR, Directory.Data);
  try {
    for (const bucket of PURGE_CACHES) {
      // The web tier's pinned PDFs: already swept above, key by key, around the spared ones.
      if (spared.size && bucket === "tentacle-imports-v1") continue;
      await caches.delete(bucket);
    }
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
