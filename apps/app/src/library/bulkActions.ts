import { REQUEST_TIMEOUT_MS, api, requestDeadline } from "../api/client.ts";
import { community } from "../api/community.ts";
import { deleteImport } from "../api/imports.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDocTitles } from "../state/useDocTitles.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { useGeneratedSheets } from "./generatedSheets.ts";
import { useImports } from "../state/useImports.ts";
import { useLibraryFolders } from "../state/useLibraryFolders.ts";
import { composeArrangedScan } from "./scanCompose.ts";
import { copyPlan, storedPlanPages } from "./reader/pagePlan.ts";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";
import { deviceStorage, parseDoc, serializeDoc } from "./annot/markDoc.ts";
import { liveParentId } from "./folderNest.ts";
import { notePieceGone } from "./shelf/shelfPieces.ts";
import { forgetScan } from "./shelf/scanSync.ts";
import type { LibraryDoc } from "./libraryDocs.ts";
import {
  canDuplicate,
  copyName,
  copyScanId,
  folderSubtree,
  resultLine,
  type SelectionPlan,
} from "./selection.ts";
import { libraryDialogCopy } from "./dialogCopy.ts";
import { appLocale } from "../i18n.ts";

/** The confirmation copy for the active locale. Read per call rather than once at
 *  module load: the player can change language while the Library is open. */
const copy = () => libraryDialogCopy(appLocale());

/**
 * What the Library's select-mode bar actually does — export, duplicate, delete — applied
 * to a whole tick list at once (the plan comes from selection.ts, which is where the rules
 * about what a ticked folder covers live).
 *
 * These reach across every store that holds a slice of "my music" (scans in useImports,
 * server imports, starred repertoire, offline pins) because a library document is a view
 * over four of them, and a batch has to speak to whichever one owns each item.
 *
 * Each action returns a short line for the UI ("3 duplicated · 1 skipped") rather than
 * throwing on a partial run: a batch of twenty where two files can't be read should
 * deliver the eighteen and say so, not fail whole.
 */

// --- export -----------------------------------------------------------------

/**
 * How many bytes of scans one share may carry.
 *
 * Nothing reaches the OS until the whole batch has been read, so a share holds every file it
 * covers alive at once — and unlike the reader, which pages its rasters, this loop has no
 * ceiling of its own: "Select all → Export" over a library of IMSLP scans is tens of MB times
 * however many tiles are on the board, and the arranged ones each rasterise a whole document
 * through `composeArrangedScan` on the way. A WebContent process that is jetsam-killed part-way
 * through does not report anything; the share sheet simply never appears and the player is
 * returned to the board as though they had not tapped it.
 *
 * The number is the same order as the guards either side of it — `COVER_PDF_MAX_BYTES` (60MB
 * for ONE document) and `AUTO_UPLOAD_MAX` (25MB per scan before the player is asked) — sized so
 * an ordinary multi-piece export goes in one sheet and only a genuinely large sweep is split.
 */
export const EXPORT_BATCH_MAX_BYTES = 100 * 1024 * 1024;

/**
 * What one scan costs to hold. A MusicXML piece has no recorded size and is a few tens of KB of
 * text; it is charged a nominal amount so that a selection of hundreds of them is still bounded
 * by something, rather than counting as free and reintroducing the unbounded case for scores.
 */
const exportWeight = (doc: LibraryDoc): number => doc.scan?.byteSize || 1024 * 1024;

/**
 * As much of the selection as one share can carry, in tick order, plus what is left over.
 *
 * The first document always goes in whatever it weighs: a single 300MB scan is one transient
 * copy — the same thing exporting it on its own has always done — and refusing it outright
 * would make a big sheet unexportable rather than merely un-batchable.
 */
export function planExportBatch(
  docs: readonly LibraryDoc[],
  max: number = EXPORT_BATCH_MAX_BYTES,
): { batch: LibraryDoc[]; overflow: LibraryDoc[] } {
  const batch: LibraryDoc[] = [];
  let bytes = 0;
  for (const doc of docs) {
    const weight = exportWeight(doc);
    if (batch.length && bytes + weight > max) return { batch, overflow: docs.slice(batch.length) };
    batch.push(doc);
    bytes += weight;
  }
  return { batch, overflow: [] };
}

/**
 * Hand the selection to the OS share sheet — one sheet with every file where the platform
 * supports multi-file sharing (iOS does), else one delivery per file via the single-file
 * path (which itself falls back to a browser download on desktop).
 *
 * Bounded by `EXPORT_BATCH_MAX_BYTES`: what does not fit is reported rather than read, so the
 * player is told there is more to come instead of watching a silent failure.
 */
export async function exportSelection(plan: SelectionPlan): Promise<string> {
  const { batch, overflow } = planExportBatch(plan.exportable);
  const files: File[] = [];
  let unreadable = 0;
  for (const doc of batch) {
    const file = await fileForDoc(doc);
    if (file) files.push(file);
    else unreadable++;
  }
  // Anything with no file behind it was never exportable in the first place; add the ones
  // whose bytes wouldn't come back (offline catalogue piece, evicted cache). The overflow is
  // NOT counted here — it was not skipped, it is waiting for a second run.
  const skipped = plan.docs.length - plan.exportable.length - overflow.length + unreadable;
  if (!files.length) return skipped ? "Nothing here could be exported" : "";
  await shareFiles(files);
  return resultLine([
    [files.length, "exported"],
    [skipped, "skipped"],
    [overflow.length, "too large to send together"],
  ]);
}

/** The real file behind a library document: a scan's pinned PDF bytes, or a piece's
 *  MusicXML. Null when the bytes can't be produced (not pinned and offline). */
async function fileForDoc(doc: LibraryDoc): Promise<File | null> {
  if (doc.kind === "pdf" && doc.scan) {
    // Raw bytes, never base64: a batch export reads every ticked scan, and the encode/decode
    // pair is three more full copies of each file on a device that is already carrying one.
    const bytes = await useImports.getState().readBytes(doc.scan.id);
    if (!bytes) return null;
    const name = `${fileStem(doc.title, "scan")}.pdf`;
    // A scan the player has re-arranged is shared as they arranged it — otherwise this button
    // and the reader's own "Export PDF" would answer differently about the same sheet, and this
    // one would send back the pages they deleted. An unarranged scan is still shared as its
    // actual bytes: the original file, losslessly, with nothing rasterised.
    const plan = storedPlanPages(doc.scan.id);
    if (plan) {
      try {
        const arranged = await composeArrangedScan(bytes, plan);
        if (arranged) return new File([new Uint8Array(arranged)], name, { type: "application/pdf" });
      } catch {
        /* couldn't rasterise (memory, a broken decode) — the file itself still beats nothing */
      }
    }
    return new File([bytes], name, { type: "application/pdf" });
  }
  if (!doc.score) return null;
  const url = api.libraryMusicXmlUrl(doc.score);
  const name = fileStem(doc.title, "score");
  // Fetch as a BLOB, never as text: a `.mxl` is a zip, and routing it through a string
  // would corrupt it. The offline pin is text-only, so it's the fallback, not the
  // first choice.
  const blob = await fetchBlob(url);
  if (blob) {
    const ext = /\.mxl(\?|$)/i.test(url) ? "mxl" : "musicxml";
    return new File([blob], `${name}.${ext}`, { type: blob.type || MUSICXML_TYPE });
  }
  const pinned = await useDownloads.getState().pinnedXml(url);
  return pinned ? new File([pinned], `${name}.musicxml`, { type: MUSICXML_TYPE }) : null;
}

const MUSICXML_TYPE = "application/vnd.recordare.musicxml+xml";

async function fetchBlob(url: string): Promise<Blob | null> {
  // A raw fetch, so it gets the deadline `request()` would have given it. A captive
  // portal accepts the connection and answers nothing, and this call sits inside the
  // export loop: one that never returned was an Export that never reached the share
  // sheet, or the pinned copy it was supposed to fall back to. The ceiling covers the
  // body too, because the bytes are the answer here.
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: deadline.signal });
    return res.ok ? await res.blob() : null;
  } catch {
    return null; // offline, or never answered — the caller tries the pinned copy
  } finally {
    deadline.cancel();
  }
}

/** One share sheet for the whole batch where that's supported, else one per file. A
 *  dismissed sheet counts as handled — we don't then also force downloads. */
async function shareFiles(files: File[]): Promise<void> {
  // `typeof navigator.share` guards the PROPERTY, not the identifier: where `navigator`
  // itself is undeclared that expression is a ReferenceError, not `"undefined"`. The app
  // always has one, but Node does not before 21 — which is what the runner pins — so any
  // test that reaches this line takes the whole suite down rather than falling through to
  // the per-file path it is supposed to.
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  if (files.length > 1 && canShare) {
    const batchable = typeof navigator.canShare === "function" ? navigator.canShare({ files }) : true;
    if (batchable) {
      try {
        await navigator.share({ files, title: `${files.length} items from your library` });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        // Anything else: fall through and deliver them one at a time.
      }
    }
  }
  for (const file of files) await shareOrSaveFile(file);
}

// --- duplicate --------------------------------------------------------------

/**
 * Copy the selection. A ticked document is copied beside itself ("Air" → "Air copy"); a
 * ticked folder is copied whole — a new folder beside the original holding a copy of
 * everything inside it, subfolders included.
 *
 * Only locally-owned scans can actually be copied (see canDuplicate in selection.ts);
 * MusicXML-backed pieces are counted as skipped rather than silently doing nothing.
 */
export async function duplicateSelection(plan: SelectionPlan, allDocs: readonly LibraryDoc[]): Promise<string> {
  let done = 0;
  let skipped = 0;

  for (const doc of plan.directDocs) {
    if (!canDuplicate(doc)) {
      skipped++;
      continue;
    }
    // A copy lands in the same folder as its original.
    const parent = useLibraryFolders.getState().membership[doc.key] ?? null;
    if (await duplicateDoc(doc, parent)) done++;
    else skipped++;
  }

  for (const folderId of plan.folderIds) {
    const res = await duplicateFolder(folderId, allDocs);
    done += res.done;
    skipped += res.skipped;
  }

  return (
    resultLine([
      [done, "duplicated"],
      [skipped, "skipped"],
    ]) || "Nothing here could be duplicated"
  );
}

/** Copy one scan: its bytes under a fresh id, its markings with it, filed where asked. */
async function duplicateDoc(doc: LibraryDoc, folderId: string | null): Promise<boolean> {
  if (doc.origin !== "scan" || !doc.scan) return false;
  const imports = useImports.getState();

  const id = copyScanId(doc.scan.id, (candidate) => useImports.getState().has(candidate));
  const title = copyName(doc.title, imports.list.map((d) => d.title));
  // Everything about the original except the three fields a copy owns for itself.
  const { id: _id, title: _title, addedAt: _addedAt, ...rest } = doc.scan;
  // `addCopy`, not `add`: the pages are copied where they lie rather than read back through
  // base64 and pushed over the bridge again — which on a big scan is what kills the app.
  const row = await imports.addCopy({ ...rest, id, title }, doc.scan.id);
  if (!row) return false;

  await copyMarks(doc.scan.id, id);
  // …and how its pages are arranged, so the copy opens the way the sheet it was copied from
  // does rather than reverting to the pages as scanned.
  copyPlan(doc.scan.id, id);
  if (folderId) useLibraryFolders.getState().assign(`scan:${id}`, folderId);
  return true;
}

/** Carry a scan's annotations onto its copy — marks are keyed by the scan id, so without
 *  this a duplicate would open blank and lose the markings the copy was made for. */
async function copyMarks(fromId: string, toId: string): Promise<void> {
  try {
    const raw = await deviceStorage.read(fromId);
    if (!raw) return;
    await deviceStorage.write(toId, serializeDoc(parseDoc(toId, raw)));
  } catch {
    /* best-effort — a copy without its markings still beats no copy */
  }
}

/**
 * Copy a folder and its whole subtree. The source's children are captured BEFORE the copy
 * is created, so the walk can't wander into the copies it is making.
 */
async function duplicateFolder(
  sourceId: string,
  allDocs: readonly LibraryDoc[],
  destParent?: string | null,
): Promise<{ done: number; skipped: number }> {
  const store = useLibraryFolders.getState();
  const source = store.folders.find((f) => f.id === sourceId);
  if (!source) return { done: 0, skipped: 1 };

  const parent = destParent !== undefined ? destParent : liveParentId(store.folders, source);
  const contents = allDocs.filter((d) => store.membership[d.key] === sourceId);
  const children = store.folders.filter((f) => liveParentId(store.folders, f) === sourceId);
  const siblingNames = store.folders
    .filter((f) => liveParentId(store.folders, f) === parent)
    .map((f) => f.name);

  const copy = store.create(copyName(source.name, siblingNames), source.color);
  if (parent) useLibraryFolders.getState().moveFolder(copy.id, parent);

  let done = 1;
  let skipped = 0;
  for (const doc of contents) {
    if (canDuplicate(doc) && (await duplicateDoc(doc, copy.id))) done++;
    else skipped++;
  }
  for (const child of children) {
    const res = await duplicateFolder(child.id, allDocs, copy.id);
    done += res.done;
    skipped += res.skipped;
  }
  return { done, skipped };
}

// --- rename -----------------------------------------------------------------

/**
 * Name one document, origin-aware — the ⋯ menu's Rename.
 *
 * A scan is this device's own file, so it is renamed for real, in the store the reader's
 * tap-to-rename already writes to (useImports) — one name, wherever the scan is opened.
 * A MusicXML piece is not ours to rewrite (the catalogue's title is shared, and a server
 * import has no rename endpoint), so the name is kept as a local override instead
 * (useDocTitles), which the library merge lays over the piece.
 *
 * A blank name means "take my name off it": the override is cleared and the catalogue
 * title returns. There is nothing to restore for a scan, so a blank one is ignored.
 */
export function renameDoc(doc: LibraryDoc, name: string): void {
  if (doc.origin === "scan" && doc.scan) {
    useImports.getState().rename(doc.scan.id, name); // ignores a blank name
    return;
  }
  // A generated sheet is wholly ours, so it renames FOR REAL rather than taking a
  // device-local title override: the name is a field of the spec we already store.
  // The id is content-addressed and excludes the title (see scales/sheet.sheetId), so
  // renaming cannot orphan the annotations hanging off it.
  const trimmed = name.trim();
  if (doc.origin === "generated" && doc.sheet && doc.score && trimmed) {
    void useGeneratedSheets.getState().add({ ...doc.sheet, title: trimmed });
    return;
  }
  useDocTitles.getState().retitle(doc.key, name);
}

// --- delete -----------------------------------------------------------------

/**
 * Delete everything ticked. A ticked folder takes its contents with it — that is what the
 * plan covers, and what the confirmation says out loud.
 *
 * NOTE this is deliberately stricter than a single tile's ⋯ "Delete folder", which moves
 * the contents up a level. One-at-a-time, keeping the contents is the kind thing; in a
 * batch, "select all → Delete" leaving every document behind would be baffling. The two
 * are told apart by their wording, not left to be guessed.
 */
export async function deleteSelection(plan: SelectionPlan, refresh: () => void): Promise<string> {
  let done = 0;
  let failed = 0;
  const folders = useLibraryFolders.getState().folders;
  // The ticked folders AND their subfolders: `remove` re-parents a survivor up a level, so
  // removing only the outer folder would strand its subfolders at the root.
  const covered = folderSubtree(folders, plan.folderIds);
  /**
   * …minus the ones the folder store will refuse. A LOCKED folder is the app's, not the
   * player's — Fundamentals is re-created on every load — and `useLibraryFolders.remove`
   * turns straight round on it. The plan knows nothing about that, so "Select all → Delete"
   * destroyed every generated sheet filed inside Fundamentals, left the folder itself sitting
   * on the board, and counted it as deleted: three statements that disagreed with each other.
   * A folder that cannot go keeps what is filed under it, and both halves are reported as
   * refused. A sheet ticked DIRECTLY is still the player's to delete — only the sweep a
   * ticked folder performs is held back.
   */
  const locked = new Set([...covered].filter((id) => folders.find((f) => f.id === id)?.locked));
  const direct = new Set(plan.directDocs.map((d) => d.key));
  const membership = useLibraryFolders.getState().membership;
  const keep = (doc: LibraryDoc): boolean =>
    !direct.has(doc.key) && locked.has(membership[doc.key] ?? "");
  for (const doc of plan.docs) {
    if (keep(doc)) {
      failed++;
      continue;
    }
    // Never prompt per item — the batch asked once, for all of it.
    //
    // One item's failure is ITS failure: without this guard a thrown fetch (offline, the
    // commonest way a delete fails) abandoned every item after it in the list, silently and
    // mid-run, so a batch of twenty could stop at the third with a line claiming three
    // deleted and nothing said about the rest.
    try {
      if (await removeDoc(doc, () => {}, false)) done++;
      else failed++;
    } catch {
      failed++;
    }
  }
  for (const id of covered) {
    if (locked.has(id)) {
      failed++;
      continue;
    }
    useLibraryFolders.getState().remove(id);
    done++;
  }
  refresh();
  return resultLine([
    [done, "deleted"],
    [failed, "couldn’t be deleted"],
  ]);
}

/**
 * Delete / un-save one document, origin-aware. Scans and imports are byte-destroying, so
 * they confirm first when `ask` is set (the ⋯ menu's single-item path); a starred or
 * downloaded piece just drops the reference. A batch passes `ask: false`, having taken
 * one confirmation for the whole run.
 *
 * Returns whether the owning store actually GAVE THE DOCUMENT UP — false for a declined
 * confirmation and for a delete the server refused. The tail below strips the piece's
 * folder, the name the player typed over it and (via the grave) its place on their other
 * devices; none of that comes back when the next listImports() hands the score back, so it
 * must not run for a delete that did not happen.
 */
export async function removeDoc(
  doc: LibraryDoc,
  refresh: () => void,
  ask = true,
): Promise<boolean> {
  const folders = useLibraryFolders.getState();
  if (doc.origin === "scan" && doc.scan) {
    if (ask && !window.confirm(copy().deleteScan(doc.title))) return false;
    await useImports.getState().remove(doc.scan.id);
  } else if (doc.origin === "import" && doc.score) {
    if (ask && !window.confirm(copy().deleteImport(doc.title))) return false;
    // Offline, or a server that said no: the score is still the account's and the next
    // listImports() hands it straight back — with, if the tail below ran, no folder, no
    // custom name and a grave telling the player's other devices to drop it.
    if (!(await deleteImport(doc.score.ext_id).catch(() => false))) return false;
    refresh();
  } else if (doc.origin === "repertoire" && doc.repertoireId != null) {
    const token = useCommunityAuth.getState().token;
    if (!token) return false;
    await community.removeRepertoire(token, doc.repertoireId);
    refresh();
  } else if (doc.origin === "download" && doc.score) {
    await useDownloads.getState().remove(doc.score.uid);
  } else if (doc.origin === "generated" && doc.score) {
    // A generated sheet is local and rebuildable — but its markings are not, so it
    // still asks before going.
    if (ask && !window.confirm(copy().deleteGenerated(doc.title))) return false;
    useGeneratedSheets.getState().remove(doc.score.ext_id);
  } else if (doc.origin === "shelf") {
    // A piece the ACCOUNT knows about whose file lives on another device. There is
    // nothing here to destroy, so say so rather than implying there is.
    if (ask && !window.confirm(copy().removeFromLibrary(doc.title))) return false;
  }
  // A starred or imported piece that is ALSO pinned for offline is one tile: the merge
  // (libraryDocs.mergeLibraryDocs) folds the download onto the listed piece and only
  // flags it. Removing the listing alone left the pin, so the next refresh rebuilt the
  // same key from downloads — back at the root, under the catalogue title, with the
  // folder, the name and the account's record already stripped by the tail below, and
  // "1 deleted" reported for a tile that was still there. The pin goes with it.
  if (doc.offline && doc.origin !== "download" && doc.score) {
    await useDownloads.getState().remove(doc.score.uid);
  }
  folders.forget(doc.key);
  useDocTitles.getState().forget(doc.key); // …and the name they gave it, if any
  // …and the account's own record of the piece, so the other device drops it too
  // instead of handing it back on the next sync (see library/shelf/).
  notePieceGone(doc.key);
  // A scan destroyed HERE also has BYTES stored against the account. The grave above stops
  // the piece coming back; this stops paying to keep pages nobody can reach any more.
  //
  // Only for a scan this device actually destroyed. An "elsewhere" tile is the same piece
  // seen from the device that does NOT hold the file, and its confirmation promises the
  // file survives on the one that does — while this call deletes the account's copy of the
  // pages, the only copy left if that device is ever wiped. It would not even stick: the
  // holding device's next sweep compares its imports against the account's stored set and
  // re-uploads the same megabytes.
  const scanId =
    doc.origin === "scan"
      ? (doc.scan?.id ?? (doc.key.startsWith("scan:") ? doc.key.slice(5) : null))
      : null;
  if (scanId) void forgetScan(scanId);
  return true;
}
