import type { LibraryScore } from "../../api/client.ts";
import type { SavedImport } from "../../state/useImports.ts";
import type { SavedSheet } from "../generatedSheets.ts";
import type { LibraryFolder } from "../../state/useLibraryFolders.ts";

/**
 * The shelf: everything that makes a pile of files into *someone's library*, in the one
 * shape that travels between their devices.
 *
 * The pieces themselves were never the whole problem. Starred repertoire and uploaded
 * imports already live on the server, so a second device listed those on its own. What it
 * could not know was the part the player actually built: which folders exist, what is
 * filed where, the order they dragged every shelf into, the names they typed over the
 * catalogue's, the fundamentals sheets they generated, and the scans they imported. All
 * of that was localStorage on one phone.
 *
 * SHAPE. Six slices, each a plain `id -> value` map, plus two parallel stamp maps saying
 * when each entry last changed (`at`) and when one was removed (`gone`). Parallel maps
 * rather than `{value, at}` wrappers because the value maps are then exactly what the
 * stores already hold — hydrating a store is an assignment, not a transform — and the
 * merge gets to be one generic function over pairs of maps (see shelfMerge.ts).
 *
 * REMOVAL NEEDS A GRAVE. Without one, merging two devices is a union and a delete never
 * sticks: the device that still has the folder hands it back on the next sync. So a
 * removal is recorded as a stamp with no value, and it competes with edits on time like
 * anything else — delete a folder on the phone, rename it on the iPad a minute later, and
 * the rename wins, because it happened later and that is what the player last meant.
 *
 * THE DEVICE OWNS THE SCHEMA. The server stores this as opaque text, so a field added
 * here reaches an old server untouched, and `normalizeShelf` below is written to accept
 * anything — a half-written blob, a document from a newer build — rather than throw. A
 * library that fails to sync must still be a library.
 */

/** One slice's worth of stamps: entry id -> epoch ms. */
export type StampMap = Record<string, number>;

/** The stamp maps, one per slice. Kept as a named type because `at` and `gone` are the
 *  same shape and the merge treats them symmetrically. */
export interface ShelfStamps {
  folders: StampMap;
  membership: StampMap;
  order: StampMap;
  titles: StampMap;
  sheets: StampMap;
  pieces: StampMap;
}

/**
 * A piece the ACCOUNT knows about, carried so a second device can list it even when it
 * does not hold the file.
 *
 * Only for pieces the server does not already know: locally imported PDF scans, and
 * pieces pinned for offline that were never starred. Repertoire and server-side imports
 * are left out on purpose — they come down from their own endpoints, and duplicating them
 * here would mean two sources of truth for the same row.
 *
 * A `score` entry is genuinely openable on the other device (its `musicxml_url` is a
 * server URL). A `pdf` entry is not — the bytes are on the device that imported them —
 * so it carries provenance instead: enough to say what the piece is and, when it came
 * from IMSLP, where to get it again. See libraryDocs.ts for how it is presented.
 */
export interface ShelfPiece {
  /** The library doc key — the same identity useLibraryDocs builds, so a piece that IS
   *  present locally dedups against this entry instead of listing twice. */
  key: string;
  kind: "pdf" | "score";
  title: string;
  composer?: string | null;
  addedAt: number;
  /** kind === "score": enough for a reader to open it without this device holding it. */
  score?: LibraryScore;
  /**
   * kind === "pdf": the scan's own record, minus the bytes.
   *
   * Carried whole rather than trimmed because the id is a hash of the file's contents:
   * import the same PDF on the other device — from IMSLP, from Files, from the share
   * sheet — and it lands on exactly this key, inheriting the folder it was filed in and
   * the annotations already written on it. Keeping page count and intrinsic size here
   * means that reunion needs no re-measuring, and until it happens the tile can still say
   * what the piece is and where it came from.
   */
  scan?: SavedImport;
}

export interface ShelfDoc {
  /** Bumped only when a field's meaning changes. Nothing reads it — every field is
   *  normalized defensively — it is here to date a blob when debugging. */
  v: number;
  /**
   * Strictly monotonic. The client pushes `rev + 1` and the server applies the write only
   * when it is ahead of what is stored, so two devices that both edited from the same rev
   * cannot both land — the loser is handed the winner's document and merges. See
   * shelfdb.py for why this guard is stricter than the one annotations use.
   */
  rev: number;
  folders: Record<string, LibraryFolder>;
  /** docKey -> folder id. Absent = the document sits at the library root. */
  membership: Record<string, string>;
  /** Order scope ("root" or a folder id) -> the hand-sorted item ids in that view. */
  order: Record<string, string[]>;
  /** docKey -> the name the player typed over the catalogue's. */
  titles: Record<string, string>;
  /** Sheet id -> the generated fundamentals spec. The spec IS the piece: a couple of
   *  hundred bytes that rebuild the notation exactly on any device. */
  sheets: Record<string, SavedSheet>;
  /** docKey -> a piece the account knows about but a device may not hold. */
  pieces: Record<string, ShelfPiece>;
  at: ShelfStamps;
  gone: ShelfStamps;
  /** The sample fundamentals sheet has been planted for this PLAYER, once ever — so a
   *  second device does not put back the one they threw away. */
  seeded: boolean;
}

export const SHELF_VERSION = 1;

/**
 * How long a grave is kept. Longer than the annotation store's 90 days because the cost
 * of forgetting differs: a resurrected mark is a stray pencil line, while a resurrected
 * piece is a deleted score reappearing in someone's library. Six months is comfortably
 * past any "I left my iPad in a drawer" window, and the graves are a few bytes each.
 */
export const GRAVE_TTL_MS = 180 * 24 * 60 * 60 * 1000;

const SLICES = ["folders", "membership", "order", "titles", "sheets", "pieces"] as const;
/** The slice names, exported so the merge can iterate them without restating the list. */
export const SHELF_SLICES = SLICES;
export type ShelfSlice = (typeof SLICES)[number];

export function emptyStamps(): ShelfStamps {
  return { folders: {}, membership: {}, order: {}, titles: {}, sheets: {}, pieces: {} };
}

export function emptyShelf(): ShelfDoc {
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

// --- defensive readers ------------------------------------------------------
// Everything below accepts `unknown` and returns something usable. The input is a blob
// off the network or out of localStorage: a truncated write, an older build's shape, or
// a newer build's shape all have to degrade to "less organisation than we hoped", never
// to a crash on the library's first paint.

function isObj(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

function readStampMap(raw: unknown): StampMap {
  if (!isObj(raw)) return {};
  const out: StampMap = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function readStamps(raw: unknown): ShelfStamps {
  const src = isObj(raw) ? raw : {};
  const out = emptyStamps();
  for (const slice of SLICES) out[slice] = readStampMap(src[slice]);
  return out;
}

/** A `id -> object` map, keeping only entries that survive `pick`. */
function readMap<T>(raw: unknown, pick: (v: unknown, key: string) => T | null): Record<string, T> {
  if (!isObj(raw)) return {};
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(raw)) {
    const kept = pick(v, k);
    if (kept !== null) out[k] = kept;
  }
  return out;
}

function readFolder(v: unknown, key: string): LibraryFolder | null {
  if (!isObj(v) || typeof v.name !== "string") return null;
  return {
    // Trust the map key over a mismatched `id` field: the key is what every other slice
    // (membership, order) points at, so it is the identity that has to hold.
    id: key,
    name: v.name,
    color: (typeof v.color === "string" ? v.color : "blue") as LibraryFolder["color"],
    ...(v.favorite === true ? { favorite: true } : {}),
    ...(typeof v.parentId === "string" ? { parentId: v.parentId } : {}),
    ...(v.locked === true ? { locked: true } : {}),
    createdAt: typeof v.createdAt === "number" ? v.createdAt : 0,
  };
}

function readSheet(v: unknown, key: string): SavedSheet | null {
  // The sheet's own loader already tolerates the shapes this has had over time; here we
  // only insist there is a spec to rebuild from, since a sheet without one renders an
  // empty document with no way to tell why.
  if (!isObj(v) || !isObj(v.sheet)) return null;
  return {
    id: key,
    sheet: v.sheet as unknown as SavedSheet["sheet"],
    addedAt: typeof v.addedAt === "number" ? v.addedAt : 0,
    // The sync stamp of a re-saved sheet (`shelfLocal.sheetStamp`). Dropping it here sent
    // every pulled sheet back to its `addedAt`, so the device that renamed one then
    // advertised a stamp OLDER than the copy it had just beaten — and the next merge
    // handed the stale name back and buried the rename.
    ...(typeof v.updatedAt === "number" ? { updatedAt: v.updatedAt } : {}),
  };
}

function readPiece(v: unknown, key: string): ShelfPiece | null {
  if (!isObj(v) || typeof v.title !== "string") return null;
  const kind = v.kind === "pdf" ? "pdf" : "score";
  // A score entry exists to be OPENED on the other device; without a url it can't be,
  // and a tile that does nothing is worse than no tile.
  if (kind === "score" && !isObj(v.score)) return null;
  return {
    key,
    kind,
    title: v.title,
    composer: typeof v.composer === "string" ? v.composer : null,
    addedAt: typeof v.addedAt === "number" ? v.addedAt : 0,
    ...(kind === "score" ? { score: v.score as LibraryScore } : {}),
    ...(kind === "pdf" && isObj(v.scan) ? { scan: v.scan as unknown as SavedImport } : {}),
  };
}

/** Coerce whatever came back into a shelf. Never throws, never returns null: an
 *  unreadable blob is an empty shelf, which merges to exactly what the device has. */
export function normalizeShelf(raw: unknown): ShelfDoc {
  if (!isObj(raw)) return emptyShelf();
  return {
    v: typeof raw.v === "number" ? raw.v : SHELF_VERSION,
    rev: typeof raw.rev === "number" && raw.rev > 0 ? Math.floor(raw.rev) : 0,
    folders: readMap(raw.folders, readFolder),
    membership: readMap(raw.membership, (v) => (typeof v === "string" && v ? v : null)),
    order: readMap(raw.order, (v) =>
      Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : null,
    ),
    titles: readMap(raw.titles, (v) => (typeof v === "string" && v.trim() ? v : null)),
    sheets: readMap(raw.sheets, readSheet),
    pieces: readMap(raw.pieces, readPiece),
    at: readStamps(raw.at),
    gone: readStamps(raw.gone),
    seeded: raw.seeded === true,
  };
}

export function parseShelf(text: string): ShelfDoc {
  try {
    return normalizeShelf(JSON.parse(text));
  } catch {
    return emptyShelf();
  }
}

export function serializeShelf(doc: ShelfDoc): string {
  return JSON.stringify(doc);
}

/**
 * Drop graves older than the TTL, and any stamp with nothing left to stamp.
 *
 * Both halves matter for a document that is re-uploaded whole: without the first, every
 * folder anyone ever deleted is carried forever; without the second, the stamp maps
 * outgrow the data they describe, since an entry that loses a merge leaves its stamp
 * behind. Applied on the way out, so what we store is what we would want to receive.
 */
export function pruneShelf(doc: ShelfDoc, now: number): ShelfDoc {
  const at = emptyStamps();
  const gone = emptyStamps();
  for (const slice of SLICES) {
    const values = doc[slice] as Record<string, unknown>;
    for (const [k, t] of Object.entries(doc.at[slice])) {
      if (k in values) at[slice][k] = t;
    }
    for (const [k, t] of Object.entries(doc.gone[slice])) {
      if (now - t < GRAVE_TTL_MS) gone[slice][k] = t;
    }
  }
  return { ...doc, at, gone };
}
