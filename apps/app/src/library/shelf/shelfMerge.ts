import type { LibraryFolder } from "../../state/useLibraryFolders.ts";
import {
  emptyStamps,
  type ShelfDoc,
  type ShelfStamps,
  type StampMap,
} from "./shelfDoc.ts";

/**
 * Reconciling two copies of the same shelf.
 *
 * Pure, no store and no React, so the rules can be unit-tested on their own — which they
 * need to be, because they are the whole feature: everything else is plumbing, and a
 * merge that quietly drops a folder loses work a player did by hand.
 *
 * THE TWO PROPERTIES THAT MATTER, and why:
 *
 * 1. **Symmetric** — `merge(a, b)` and `merge(b, a)` are the same document. Two devices
 *    each merge local+remote before pushing, so if they disagreed about the result they
 *    would push different documents at each other forever, each one's write looking to
 *    the other like a change worth answering. Every tie below therefore breaks on the
 *    *content*, never on which argument it arrived in.
 * 2. **Idempotent** — merging a document with itself changes nothing, so a device that
 *    re-syncs without touching anything uploads nothing.
 *
 * PER-ENTRY LAST-WRITE-WINS, not union. Annotations merge as a union because losing a
 * mark loses handwriting nobody can reproduce. A shelf is the opposite: its entries are
 * *decisions* — this folder is called that, this piece is filed there, this shelf is in
 * that order — and two devices holding different decisions about one entry have exactly
 * one sensible resolution, which is the one made later. Unioning them is not even
 * expressible: a piece cannot be in two folders, and two orderings of a shelf do not add.
 *
 * The unit is the ENTRY, though, never the document. Rename a folder on the phone and
 * reorder a shelf on the iPad and both survive, because they are different keys. Only a
 * genuine collision — the same folder renamed on both — has a loser.
 */

/** One device's claim about one entry: it exists (with this value), or it was removed. */
interface Claim<T> {
  at: number;
  live: boolean;
  value?: T;
}

/**
 * Which of two claims stands.
 *
 * Later wins. On an exact tie — the same millisecond, which in practice means the same
 * event reaching us twice — existing beats removed (never throw data away on a
 * coin-flip), and two different values break on their serialized form: arbitrary, but
 * *identically* arbitrary on both devices, which is the property that matters.
 */
function stronger<T>(x: Claim<T>, y: Claim<T>): Claim<T> {
  if (x.at !== y.at) return x.at > y.at ? x : y;
  if (x.live !== y.live) return x.live ? x : y;
  if (!x.live) return x;
  return JSON.stringify(x.value ?? null) >= JSON.stringify(y.value ?? null) ? x : y;
}

/** The claim one side makes about one key: its removal if that is the later of the two,
 *  else its value, else nothing at all. */
function claimOf<T>(
  values: Record<string, T>,
  at: StampMap,
  gone: StampMap,
  key: string,
): Claim<T> | null {
  const live = key in values ? { at: at[key] ?? 0, live: true, value: values[key] } : null;
  const dead = key in gone ? { at: gone[key], live: false } : null;
  if (live && dead) return stronger(live, dead);
  return live ?? dead;
}

interface MergedSlice<T> {
  values: Record<string, T>;
  at: StampMap;
  gone: StampMap;
}

/**
 * Merge one slice: every key either side has ever had an opinion about, resolved to the
 * stronger claim.
 *
 * A key whose winner is a removal keeps only its grave — that is what makes a delete
 * stick across a sync instead of the other device handing the entry straight back. A key
 * whose winner is a value DROPS any older grave: it has been outvoted, and keeping it
 * would grow the document forever for no effect.
 */
function mergeSlice<T>(
  a: Record<string, T>,
  aAt: StampMap,
  aGone: StampMap,
  b: Record<string, T>,
  bAt: StampMap,
  bGone: StampMap,
): MergedSlice<T> {
  const out: MergedSlice<T> = { values: {}, at: {}, gone: {} };
  const keys = new Set([
    ...Object.keys(a),
    ...Object.keys(aGone),
    ...Object.keys(b),
    ...Object.keys(bGone),
  ]);
  for (const key of keys) {
    const ca = claimOf(a, aAt, aGone, key);
    const cb = claimOf(b, bAt, bGone, key);
    const win = ca && cb ? stronger(ca, cb) : (ca ?? cb);
    if (!win) continue;
    if (win.live) {
      out.values[key] = win.value as T;
      out.at[key] = win.at;
    } else {
      out.gone[key] = win.at;
    }
  }
  return out;
}

/**
 * Break any cycle the merge created, by cutting the folder loose to the root.
 *
 * Neither device can produce a cycle on its own — `canNest` refuses those moves — but two
 * of them can between syncs: file A under B on the phone while filing B under A on the
 * iPad, and both moves are the newest thing said about their own folder, so both survive.
 * A cycle is not a cosmetic problem: those folders belong to no root, so they and
 * everything in them would simply never appear.
 *
 * Cut deterministically (ids in sorted order, first folder whose walk doesn't terminate
 * goes to the root) so both devices repair to the same tree without talking about it.
 */
function breakCycles(folders: Record<string, LibraryFolder>): Record<string, LibraryFolder> {
  const out = { ...folders };
  const ids = Object.keys(out).sort();
  for (const id of ids) {
    const seen = new Set<string>([id]);
    let at = out[id].parentId;
    while (at != null && out[at]) {
      if (seen.has(at)) {
        out[id] = { ...out[id], parentId: undefined };
        break;
      }
      seen.add(at);
      at = out[at].parentId;
    }
  }
  return out;
}

/** Union two shelves, losing nothing either device still means. */
export function mergeShelf(a: ShelfDoc, b: ShelfDoc): ShelfDoc {
  const folders = mergeSlice(a.folders, a.at.folders, a.gone.folders, b.folders, b.at.folders, b.gone.folders);
  const membership = mergeSlice(
    a.membership, a.at.membership, a.gone.membership,
    b.membership, b.at.membership, b.gone.membership,
  );
  const order = mergeSlice(a.order, a.at.order, a.gone.order, b.order, b.at.order, b.gone.order);
  const titles = mergeSlice(a.titles, a.at.titles, a.gone.titles, b.titles, b.at.titles, b.gone.titles);
  const sheets = mergeSlice(a.sheets, a.at.sheets, a.gone.sheets, b.sheets, b.at.sheets, b.gone.sheets);
  const pieces = mergeSlice(a.pieces, a.at.pieces, a.gone.pieces, b.pieces, b.at.pieces, b.gone.pieces);

  const at: ShelfStamps = { ...emptyStamps() };
  const gone: ShelfStamps = { ...emptyStamps() };
  for (const [slice, merged] of [
    ["folders", folders], ["membership", membership], ["order", order],
    ["titles", titles], ["sheets", sheets], ["pieces", pieces],
  ] as const) {
    at[slice] = merged.at;
    gone[slice] = merged.gone;
  }

  return {
    v: Math.max(a.v, b.v),
    // The merged document is at least as new as either input; the push that follows
    // takes it one further, which is what the server's strict guard requires.
    rev: Math.max(a.rev, b.rev),
    folders: breakCycles(folders.values),
    membership: membership.values,
    order: order.values,
    titles: titles.values,
    sheets: sheets.values,
    pieces: pieces.values,
    at,
    gone,
    // Once-ever means once for the PLAYER: if either device has already planted the
    // sample sheet, no device plants it again. OR is the only merge that can't undo it.
    seeded: a.seeded || b.seeded,
  };
}

/**
 * A content signature, so an unchanged shelf is never re-uploaded.
 *
 * Excludes `rev` deliberately: rev counts *pushes*, so folding it in would make every
 * upload look like a change and the next one would follow it, forever.
 */
export function shelfSignature(doc: ShelfDoc): string {
  return JSON.stringify([
    doc.folders, doc.membership, doc.order, doc.titles, doc.sheets, doc.pieces,
    doc.at, doc.gone, doc.seeded,
  ]);
}
