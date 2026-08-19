import { accountScope, scopedKey } from "../../state/accountScope.ts";
import type { ShelfPiece, StampMap } from "./shelfDoc.ts";

/**
 * The account's record of which pieces are on its shelf — the half the server doesn't
 * already know.
 *
 * Most of a library needs nothing here. Starred repertoire and uploaded imports live on
 * the server, so a second device lists them by asking. What has no server behind it is the
 * PDF a player imported from IMSLP and the piece they pinned for offline without ever
 * starring it: on one device, and invisible from anywhere else.
 *
 * WHY THIS IS RECORDED RATHER THAN DERIVED, and it matters. The obvious implementation is
 * to read `useImports.list` when building the shelf. But that list is not account-scoped —
 * it indexes files in the device's own sandbox — so on a shared device it holds whatever
 * the last person imported, and deriving from it would upload one player's scans into the
 * next player's account. So a piece is written here at the moment it is added, by whoever
 * is signed in then, into a store that IS account-scoped. Nothing is inferred from what
 * happens to be lying on the disk.
 *
 * A LEAF ON PURPOSE. `useImports` and `useDownloads` call in here, and both are imported
 * by stores this module would otherwise want — so it depends on nothing but the scope
 * manager, and the assembling and applying live a level up in shelfLocal.ts. (The
 * annotation sync learned this the hard way: a module-level const read while an import
 * cycle is still resolving is a TDZ crash at boot, not a warning.)
 */
const KEY = "tentacle.library.shelf.v1";

interface Persisted {
  /**
   * The rev this device last agreed with the server on. The next push sends `rev + 1`,
   * which the server applies only if it is genuinely ahead — see shelfdb.py.
   */
  rev: number;
  pieces: Record<string, ShelfPiece>;
  at: StampMap;
  gone: StampMap;
  /**
   * Whether the one-time sweep of pieces that predate this feature has run. Without it a
   * library built before the shelf existed would never reach the account: nothing would
   * ever call `notePiece` for a scan imported last year.
   */
  backfilled: boolean;
}

const empty = (): Persisted => ({ rev: 0, pieces: {}, at: {}, gone: {}, backfilled: false });

function readStamps(raw: unknown): StampMap {
  if (!raw || typeof raw !== "object") return {};
  const out: StampMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function load(): Persisted {
  try {
    const raw = JSON.parse(localStorage.getItem(scopedKey(KEY)) || "{}") as Partial<Persisted>;
    return {
      rev: typeof raw.rev === "number" && raw.rev > 0 ? Math.floor(raw.rev) : 0,
      pieces:
        raw.pieces && typeof raw.pieces === "object" ? (raw.pieces as Record<string, ShelfPiece>) : {},
      at: readStamps(raw.at),
      gone: readStamps(raw.gone),
      backfilled: raw.backfilled === true,
    };
  } catch {
    return empty();
  }
}

let state: Persisted = load();

function save(): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(state));
  } catch {
    /* storage full / unavailable — the piece is still on this device; only the account's
       knowledge of it is lost, and the next add re-records it */
  }
}

/** Nudge the sync that the manifest moved.
 *
 *  This is a plain module, not a zustand store, so `subscribe` isn't available to the
 *  sync — and it must not be: `useImports` and `useDownloads` write here, and giving them
 *  a store to import would rebuild the very cycle this module is a leaf to avoid. An event
 *  keeps the dependency one-way. Nobody listening (tests, no sync mounted) is fine: the
 *  manifest is already saved, and the next push picks it up regardless. */
function announce(): void {
  try {
    window.dispatchEvent(new Event("tentacle:shelf-piece"));
  } catch {
    /* no window (tests) — the sync isn't running there either */
  }
}

/** This account's manifest, as the shelf document's three matching maps. */
export function pieceManifest(): { pieces: Record<string, ShelfPiece>; at: StampMap; gone: StampMap } {
  return { pieces: state.pieces, at: state.at, gone: state.gone };
}

export const shelfRev = (): number => state.rev;

export function setShelfRev(rev: number): void {
  if (rev === state.rev) return;
  state = { ...state, rev };
  save();
}

export const backfillDone = (): boolean => state.backfilled;

/**
 * Record a piece as belonging to this account's shelf.
 *
 * Called at the moment a piece is added on this device — an imported scan, a piece pinned
 * for offline — so the other device can list it. Re-recording an existing piece refreshes
 * its stamp, which is what makes re-importing a file the player deleted bring it back
 * rather than losing to the old grave.
 *
 * `at` is a parameter rather than always `Date.now()` so the one-time backfill can file a
 * scan under the date it was actually imported, instead of stamping a five-year-old
 * library as though all of it arrived the afternoon this shipped.
 */
export function notePiece(piece: ShelfPiece, at: number = Date.now()): void {
  const pieces = { ...state.pieces, [piece.key]: piece };
  const stamps = { ...state.at, [piece.key]: at };
  const gone = { ...state.gone };
  delete gone[piece.key];
  state = { ...state, pieces, at: stamps, gone };
  save();
  announce();
}

/** Record that a piece left the shelf, so the merge's union can't hand it back. */
export function notePieceGone(key: string): void {
  const pieces = { ...state.pieces };
  const stamps = { ...state.at };
  delete pieces[key];
  delete stamps[key];
  state = { ...state, pieces, at: stamps, gone: { ...state.gone, [key]: Date.now() } };
  save();
  announce();
}

/** Replace the manifest with the account's merged copy (called by shelfLocal.applyShelf). */
export function setManifest(
  pieces: Record<string, ShelfPiece>,
  at: StampMap,
  gone: StampMap,
  rev: number,
): void {
  state = { ...state, pieces, at, gone, rev };
  save();
  announce(); // a sync landing while the library is open re-renders it
}

export function markBackfilled(): void {
  if (state.backfilled) return;
  state = { ...state, backfilled: true };
  save();
}

/** Follow the signed-in account. There is no `absorbAnon` work to do: a piece added while
 *  signed out was added to the device, and the sweep in shelfSync.ts picks it up on the
 *  first sync — which is the same path that catches everything else predating this. */
accountScope.register({
  reload: () => {
    state = load();
  },
  absorbAnon: () => {},
});
