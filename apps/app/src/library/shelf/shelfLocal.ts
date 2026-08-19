import { useDocTitles } from "../../state/useDocTitles.ts";
import { useLibraryFolders } from "../../state/useLibraryFolders.ts";
import { markSampleSeeded, sampleSeeded, useGeneratedSheets, type SavedSheet } from "../generatedSheets.ts";
import { emptyStamps, SHELF_VERSION, type ShelfDoc } from "./shelfDoc.ts";
import { pieceManifest, setManifest, shelfRev } from "./shelfPieces.ts";

/**
 * The shelf as this device currently has it, and the other direction: an agreed shelf
 * written back into the stores that render it.
 *
 * The stores stay the source of truth and keep owning their own logic — this only
 * translates between four of them and the one document that travels (shelfDoc.ts). Kept
 * apart from the network lifecycle in shelfSync.ts so that "what is a shelf" and "when do
 * we talk about it" are separately readable, and separately testable.
 */

/** Index a list by id — the document's maps are keyed for merging, while the stores hold
 *  arrays because that is what a grid renders. */
function byId<T extends { id: string }>(rows: readonly T[]): Record<string, T> {
  const out: Record<string, T> = {};
  for (const row of rows) out[row.id] = row;
  return out;
}

/** A generated sheet's stamp: when its spec was last written. `updatedAt` only exists on
 *  a sheet re-saved since this shipped, so fall back to when it was added. */
const sheetStamp = (s: SavedSheet): number => s.updatedAt ?? s.addedAt ?? 0;

/** Everything this device would tell the account about its library. */
export function localShelf(): ShelfDoc {
  const f = useLibraryFolders.getState();
  const t = useDocTitles.getState();
  const g = useGeneratedSheets.getState();
  const manifest = pieceManifest();
  const sheetStamps: Record<string, number> = {};
  for (const s of g.list) sheetStamps[s.id] = sheetStamp(s);
  return {
    v: SHELF_VERSION,
    rev: shelfRev(),
    folders: byId(f.folders),
    membership: f.membership,
    order: f.order,
    titles: t.titles,
    sheets: byId(g.list),
    pieces: manifest.pieces,
    at: {
      // A folder that predates stamping falls back to when it was created: the best
      // available answer, and one that correctly loses to any edit made since.
      folders: Object.fromEntries(
        f.folders.map((x) => [x.id, f.stamps.folders[x.id] ?? x.createdAt ?? 0]),
      ),
      membership: f.stamps.membership,
      order: f.stamps.order,
      titles: t.stamps,
      sheets: sheetStamps,
      pieces: manifest.at,
    },
    gone: {
      folders: f.graves.folders,
      membership: f.graves.membership,
      order: f.graves.order,
      titles: t.graves,
      sheets: g.graves,
      pieces: manifest.gone,
    },
    seeded: sampleSeeded(),
  };
}

/**
 * Write an agreed shelf back into the stores.
 *
 * Every store persists as it hydrates: the merge IS this device's shelf now, not a view of
 * it, and a device that applied a merge and then closed before pushing must come back
 * holding the merged version rather than the one it started with.
 */
export function applyShelf(doc: ShelfDoc): void {
  useLibraryFolders.getState().hydrate({
    folders: Object.values(doc.folders),
    membership: doc.membership,
    order: doc.order,
    stamps: { folders: doc.at.folders, membership: doc.at.membership, order: doc.at.order },
    graves: { folders: doc.gone.folders, membership: doc.gone.membership, order: doc.gone.order },
  });
  useDocTitles.getState().hydrate({
    titles: doc.titles,
    stamps: doc.at.titles,
    graves: doc.gone.titles,
  });
  // Newest first, matching the order `add` builds — the grid's natural order is by date,
  // and a hydrate that scrambled it would look like a reshuffle the player didn't ask for.
  const sheets = Object.values(doc.sheets).sort((a, b) => sheetStamp(b) - sheetStamp(a));
  useGeneratedSheets.getState().hydrate(sheets, doc.gone.sheets);
  setManifest(doc.pieces, doc.at.pieces, doc.gone.pieces, doc.rev);
  // Once the account says the sample has been planted, this device must not plant it
  // again — that is the whole point of carrying the flag.
  if (doc.seeded) markSampleSeeded();
}

/** An empty shelf carrying only this device's rev — what a signed-out or unreachable
 *  sync merges against, so the caller never has to special-case "no remote half". */
export function emptyLocalShelf(): ShelfDoc {
  return {
    v: SHELF_VERSION,
    rev: 0,
    folders: {},
    membership: {},
    order: {},
    titles: {},
    sheets: {},
    pieces: {},
    at: emptyStamps(),
    gone: emptyStamps(),
    seeded: false,
  };
}
