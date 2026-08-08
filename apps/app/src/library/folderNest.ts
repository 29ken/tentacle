/**
 * Nesting rules for library folders.
 *
 * A folder carries an optional `parentId`, making the folder set a tree (absent = at the
 * library root). The one invariant the tree must keep is acyclicity — a folder can never
 * sit inside itself or any of its own descendants — and this is where that's decided.
 * Pure list-walking, no store and no React, so it can be unit-tested on its own
 * (see folderNest.test.ts).
 */

/** The shape both helpers need — `LibraryFolder` satisfies this. */
export interface ParentLink {
  id: string;
  parentId?: string;
}

/** A folder's live parent: its `parentId` if that folder still exists, else null (root).
 *  A stored link can go stale — the parent was deleted while this data sat in
 *  localStorage — and a stale link must read as "at the root", never as "invisible". */
export function liveParentId(folders: readonly ParentLink[], folder: ParentLink): string | null {
  const id = folder.parentId;
  return id != null && folders.some((f) => f.id === id) ? id : null;
}

/** May folder `id` be filed under `parentId` (null = the root)? Refuses the moves that
 *  would corrupt the tree: an unknown destination, a folder into itself, or into one of
 *  its own descendants (a cycle). */
export function canNest(folders: ParentLink[], id: string, parentId: string | null): boolean {
  if (parentId == null) return true;
  const byId = new Map(folders.map((f) => [f.id, f] as const));
  if (!byId.has(parentId)) return false;
  // Walk up from the destination; meeting `id` means the destination sits inside it.
  // The hop cap keeps an already-corrupted (cyclic) store from hanging the walk.
  let at: ParentLink | undefined = byId.get(parentId);
  for (let hops = 0; at && hops < folders.length; hops++) {
    if (at.id === id) return false;
    at = at.parentId != null ? byId.get(at.parentId) : undefined;
  }
  return true;
}
