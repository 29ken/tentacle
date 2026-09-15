import { folderIdOf, isFolderItem } from "./libraryOrder.ts";
import { liveParentId, type ParentLink } from "./folderNest.ts";
import type { LibraryDoc } from "./libraryDocs.ts";

/**
 * Multi-select for the Library grid — the pure half.
 *
 * Tapping "Select" turns every tile into a checkbox (the iOS Files / Photos gesture), and
 * the bar that appears acts on the whole tick list at once: export, duplicate, delete. The
 * selection itself is just a list of the same grid item ids the order and drag layers use
 * (a doc key, or `folder:<id>` — see libraryOrder.ts), so nothing here needs to know how a
 * tile is drawn.
 *
 * The one rule with teeth is what a ticked FOLDER means: it stands for the folder *and
 * everything inside it, recursively*. So "select a folder, press Delete" deletes its
 * contents too, and "press Export" hands over every document under it. `planSelection`
 * resolves that once, and the bar, the confirmation copy and the actions all read the same
 * answer instead of each re-deriving it (see bulkActions.ts for the side-effecting half).
 *
 * Ids that no longer resolve — a doc deleted in another tab, a folder that went away —
 * are dropped by the plan rather than counted, so a stale tick can never make the bar
 * promise something it can't do.
 */

/** Add an item to the selection, or take it out if it's already ticked. */
export function toggleSelected(selected: readonly string[], itemId: string): string[] {
  return selected.includes(itemId)
    ? selected.filter((id) => id !== itemId)
    : [...selected, itemId];
}

/** Is every item on screen ticked? (Drives "Select all" ⇄ "Deselect all".) */
export function allSelected(selected: readonly string[], visibleIds: readonly string[]): boolean {
  return visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
}

/**
 * A document can be duplicated only when this device owns its bytes — that is, a local
 * scan (useImports). MusicXML-backed pieces can't be: an imported score is deduped
 * server-side by content hash (a re-upload of the same file returns the existing row,
 * see /library/import), and a starred or downloaded catalogue piece is a *reference* to
 * a shared score, not a copy anyone owns. So Duplicate reports those as skipped rather
 * than pretending.
 */
export const canDuplicate = (doc: LibraryDoc): boolean => doc.origin === "scan" && !!doc.scan;

/** A document can be exported when there's a real file behind it — a scan's pinned PDF
 *  bytes, or a piece's MusicXML. */
export const canExport = (doc: LibraryDoc): boolean =>
  // `elsewhere` carries a scan RECORD without the bytes behind it (the file is on the
  // player's other device), so it would otherwise be counted as exportable and then
  // reported as skipped once the read came back empty. Rule it out where the count is
  // taken, so the tally the bar shows is the truth.
  doc.elsewhere ? false : doc.kind === "pdf" ? !!doc.scan : !!doc.score;

/** What a tick list actually resolves to, once folders are expanded. */
export interface SelectionPlan {
  /** Folders the user ticked directly, outermost first (their subfolders are implied). */
  folderIds: string[];
  /** Every document the selection covers — ticked directly, or sitting under a ticked
   *  folder — each once, in tick order then folder-contents order. */
  docs: LibraryDoc[];
  /** Documents ticked directly, i.e. not merely swept in by a folder. */
  directDocs: LibraryDoc[];
  /** The subset that can be handed to the OS share sheet. */
  exportable: LibraryDoc[];
  /** The subset that can be copied (see canDuplicate). */
  duplicable: LibraryDoc[];
  /** How many tiles are ticked — folders + directly-ticked docs, resolved ones only. */
  count: number;
}

export interface SelectionInput {
  selected: readonly string[];
  /** Every document in the library, not just the open view — a ticked folder's contents
   *  live wherever they live. */
  docs: readonly LibraryDoc[];
  folders: readonly ParentLink[];
  /** docKey -> folderId, from useLibraryFolders. */
  membership: Readonly<Record<string, string>>;
}

/**
 * A ticked folder covers its whole subtree, so collect the folder ids underneath the ones
 * that were ticked. Walks down repeatedly rather than recursing on a parent map, which
 * keeps it honest about the stale-link-reads-as-root rule (`liveParentId`) the rest of the
 * folder layer follows.
 */
export function folderSubtree(folders: readonly ParentLink[], roots: readonly string[]): Set<string> {
  const covered = new Set(roots);
  for (;;) {
    let grew = false;
    for (const f of folders) {
      if (covered.has(f.id)) continue;
      const parent = liveParentId(folders, f);
      if (parent && covered.has(parent)) {
        covered.add(f.id);
        grew = true;
      }
    }
    if (!grew) return covered;
  }
}

/** Resolve a tick list into the folders, documents and capabilities the bar acts on. */
export function planSelection({ selected, docs, folders, membership }: SelectionInput): SelectionPlan {
  const live = new Set(folders.map((f) => f.id));
  const byKey = new Map(docs.map((d) => [d.key, d]));

  const folderIds: string[] = [];
  const directDocs: LibraryDoc[] = [];
  for (const itemId of selected) {
    if (isFolderItem(itemId)) {
      const id = folderIdOf(itemId);
      if (id && live.has(id)) folderIds.push(id);
    } else {
      const doc = byKey.get(itemId);
      if (doc) directDocs.push(doc);
    }
  }

  // Ticked folders sweep in everything filed under them, at any depth.
  const covered = folderSubtree(folders, folderIds);
  const seen = new Set(directDocs.map((d) => d.key));
  const all = [...directDocs];
  if (covered.size) {
    for (const doc of docs) {
      const parent = membership[doc.key];
      if (parent && covered.has(parent) && !seen.has(doc.key)) {
        seen.add(doc.key);
        all.push(doc);
      }
    }
  }

  return {
    folderIds,
    docs: all,
    directDocs,
    exportable: all.filter(canExport),
    duplicable: all.filter(canDuplicate),
    count: folderIds.length + directDocs.length,
  };
}

/**
 * "Air.pdf" duplicated becomes "Air copy", then "Air copy 2" — Finder's rule, so a run of
 * duplicates stays readable instead of collecting a stack of identical names. `taken` is
 * whatever names already exist beside it.
 */
export function copyName(title: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = `${title} copy`;
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * The shape of a scan id the ACCOUNT will store: a content hash, or a duplicate's derived
 * id. Mirrors the server's `_SCAN_ID` (apps/server/app/library/api.py), and the test holds
 * `copyScanId` to it — a copy whose id the server refused was uploaded on every sweep, got
 * a 400 each time, and never reached the account at all.
 */
export const STORABLE_SCAN_ID = /^[0-9a-f]{8,64}(?:-copy[0-9]*)?$/;

/** A free id for a duplicated scan. Scans are content-addressed (the id IS the hash of
 *  the bytes), so a byte-identical copy has to be given a derived id or it would dedup
 *  straight back onto the original — and that id is also the copy's own annotation and
 *  page-cache key, which is exactly what a separate copy wants. */
export function copyScanId(id: string, taken: (id: string) => boolean): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${id}-copy` : `${id}-copy${n}`;
    if (!taken(candidate)) return candidate;
  }
}

/** One line describing what an action did, e.g. "3 duplicated · 1 skipped". Empty parts
 *  are dropped so a clean run just says "3 duplicated". */
export function resultLine(parts: Array<[number, string]>): string {
  return parts
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`)
    .join(" · ");
}
