/**
 * Hand-sorted order for the Library grid.
 *
 * Folders and documents share **one** sequence per view, so a folder can sit between two
 * scores instead of being penned into a row of its own. The persisted form is just a list
 * of item ids (see useLibraryFolders.order), keyed by the view it belongs to — the root,
 * or a folder you've drilled into.
 *
 * Item id: a document uses its own already-namespaced doc key (`scan:…` / `piece:…`), a
 * folder uses `folder:<id>`, so the two can never collide inside one list.
 *
 * Pure list algebra, no React and no store — the rules that decide where a piece lands
 * are worth testing on their own (see libraryOrder.test.ts).
 */

const FOLDER_PREFIX = "folder:";

/** The grid item id for a folder (documents are keyed by their own doc key). */
export const folderItemId = (id: string): string => `${FOLDER_PREFIX}${id}`;

/** Is this grid item a folder? */
export const isFolderItem = (itemId: string): boolean => itemId.startsWith(FOLDER_PREFIX);

/** The folder id behind a `folder:<id>` grid item, or null if it isn't one. */
export const folderIdOf = (itemId: string): string | null =>
  isFolderItem(itemId) ? itemId.slice(FOLDER_PREFIX.length) : null;

/** Which stored order list a view uses: the library root, or the folder you're inside. */
export const orderScope = (folderId: string | null): string => folderId ?? "root";

/**
 * The order to actually render: the saved sequence, filtered to what still exists, with
 * anything it has never seen appended in its natural order.
 *
 * Appending is deliberate — a piece added after you sorted the shelf by hand goes to the
 * end rather than shouldering into the middle of an arrangement you chose. Until the
 * first drag there is no saved list at all, and the natural order (folders, then newest
 * documents first) stands unchanged.
 */
export function applyOrder(natural: string[], saved: string[] | undefined): string[] {
  if (!saved || saved.length === 0) return natural;
  const present = new Set(natural);
  const placed: string[] = [];
  const seen = new Set<string>();
  for (const id of saved) {
    if (present.has(id) && !seen.has(id)) {
      seen.add(id);
      placed.push(id);
    }
  }
  if (placed.length === 0) return natural;
  return [...placed, ...natural.filter((id) => !seen.has(id))];
}

/**
 * Move `id` so that it comes to rest at `index` — an insertion index measured against the
 * list as it stands *now* (the dragged tile still in place), which is what the grid
 * geometry reports. Returns the list unchanged when the move is a no-op.
 */
export function moveTo(ids: string[], id: string, index: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const rest = ids.filter((x) => x !== id);
  // Past its own slot, every later item has already shifted left by one.
  const to = Math.max(0, Math.min(rest.length, index > from ? index - 1 : index));
  if (to === from) return ids;
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}

/**
 * Re-sort inside a *filtered* view, and give back the full order to store.
 *
 * With the filter box in use the grid shows `visible`, a subsequence of `all` — so a drop
 * between two tiles on screen says nothing about the hidden tiles either side of them.
 * The move is translated by neighbour: the item goes straight after whichever tile it now
 * follows on screen (or straight before the one it now precedes, at the front), which
 * leaves everything filtered out sitting where it was. With no filter, `visible` is `all`
 * and this is exactly `moveTo`.
 */
export function moveWithin(all: string[], visible: string[], id: string, index: number): string[] {
  const moved = moveTo(visible, id, index);
  if (moved === visible) return all;
  const rest = all.filter((x) => x !== id);
  const at = moved.indexOf(id);
  const after = at > 0 ? moved[at - 1] : null;
  if (after != null) {
    const j = rest.indexOf(after);
    const to = j < 0 ? rest.length : j + 1;
    return [...rest.slice(0, to), id, ...rest.slice(to)];
  }
  // It landed first on screen: sit just ahead of whatever now follows it.
  const before = at + 1 < moved.length ? moved[at + 1] : null;
  const j = before == null ? -1 : rest.indexOf(before);
  const to = j < 0 ? 0 : j;
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}

/** Shuffle `id` one place earlier (-1) or later (+1) among the tiles on screen — the
 *  menu's keyboard-reachable equivalent of dragging, for when a long-press is awkward. */
export function nudgeWithin(
  all: string[],
  visible: string[],
  id: string,
  delta: -1 | 1,
): string[] {
  const from = visible.indexOf(id);
  if (from < 0) return all;
  if (from + delta < 0 || from + delta >= visible.length) return all;
  // Insertion indices are measured with the tile still in place, so one place later is
  // "before the tile after next".
  return moveWithin(all, visible, id, delta < 0 ? from - 1 : from + 2);
}

/** Drop an item from every stored order (its folder or its file is gone). */
export function forgetFromOrders(
  orders: Record<string, string[]>,
  itemId: string,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [scope, ids] of Object.entries(orders)) {
    out[scope] = ids.includes(itemId) ? ids.filter((id) => id !== itemId) : ids;
  }
  return out;
}
