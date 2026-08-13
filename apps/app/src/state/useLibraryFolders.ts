import { create } from "zustand";
import { canNest, liveParentId } from "../library/folderNest.ts";
import { folderItemId, forgetFromOrders } from "../library/libraryOrder.ts";

/**
 * Folders for the sheet-music library — the GoodNotes-style organisation layer.
 *
 * A folder is purely a client-side grouping: the documents themselves already live
 * in their own stores (local PDF scans in useImports, MusicXML imports on the server,
 * saved repertoire in the community API, offline pins in useDownloads). This store
 * only holds the folders and a membership map from a document's stable key to the
 * folder it's filed under — so filing a piece never copies or moves the underlying
 * file, it just tags it.
 *
 * DOC KEY: the join key is the same stable identity useLibraryDocs builds
 * (`scan:<hash>` for a scan, `piece:<source>:<ext_id>` for anything MusicXML-backed),
 * so a re-imported file lands back in its folder instead of orphaning.
 *
 * Local-only + persisted to localStorage, mirroring useImports/useDownloads (manual
 * load/save rather than the persist middleware, to match the rest of the app).
 */
const KEY = "tentacle.library.folders";

/** Fixed palette — stored as a key and themed in CSS (`.library-folder[data-color]`)
 *  so a colour reads correctly in both light and dark. */
export const FOLDER_COLORS = [
  "blue",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "violet",
  "pink",
  "slate",
] as const;
export type FolderColor = (typeof FOLDER_COLORS)[number];

export interface LibraryFolder {
  id: string;
  name: string;
  color: FolderColor;
  /** Starred folders sort to the front and show a badge (GoodNotes favourites). */
  favorite?: boolean;
  /** The folder this one nests inside; absent = at the library root. The tree is kept
   *  acyclic by moveFolder (see library/folderNest.ts). */
  parentId?: string;
  /**
   * A folder the app owns and the player cannot delete — currently only Fundamentals,
   * which is where every generated sheet is filed. Locking it is what lets generated
   * sheets stay out of the root grid: there is always somewhere for them to go, so
   * they never need a top-level slot each. Its CONTENTS are ordinary and deletable.
   */
  locked?: boolean;
  createdAt: number;
}

/** The folder generated fundamentals sheets live in. A fixed id, not a minted one, so
 *  the seed is idempotent and membership survives a reinstall. */
export const FUNDAMENTALS_FOLDER_ID = "fundamentals";

interface Persisted {
  folders: LibraryFolder[];
  /** docKey -> folderId. Absent = the document sits at the library root. */
  membership: Record<string, string>;
  /**
   * The hand-sorted grid order, per view: scope ("root" or a folder id) -> item ids,
   * where folders and documents share one sequence (see library/libraryOrder.ts). A
   * scope with no entry has never been re-sorted and uses the natural order.
   */
  order: Record<string, string[]>;
}

/** Keep only well-formed `scope -> string[]` entries — this comes back off localStorage,
 *  where an older build (or a half-written value) may have left something else. */
function readOrder(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [scope, ids] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(ids)) out[scope] = ids.filter((id): id is string => typeof id === "string");
  }
  return out;
}

/** The built-in Fundamentals folder, added to any library that does not have it —
 *  including a brand-new one, so it is there before the first sheet is generated. */
function withFundamentals(folders: LibraryFolder[]): LibraryFolder[] {
  if (folders.some((f) => f.id === FUNDAMENTALS_FOLDER_ID)) return folders;
  return [
    ...folders,
    {
      id: FUNDAMENTALS_FOLDER_ID,
      name: "Fundamentals",
      color: "teal",
      locked: true,
      createdAt: 0, // oldest, so it sorts to the back of a by-age list rather than jumping the queue
    },
  ];
}

function load(): Persisted {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}") as Partial<Persisted>;
    return {
      folders: withFundamentals(Array.isArray(raw.folders) ? raw.folders : []),
      membership: raw.membership && typeof raw.membership === "object" ? raw.membership : {},
      order: readOrder(raw.order),
    };
  } catch {
    return { folders: withFundamentals([]), membership: {}, order: {} };
  }
}

function save(state: Persisted): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({ folders: state.folders, membership: state.membership, order: state.order }),
    );
  } catch {
    /* storage full / unavailable — organisation is best-effort, the files still open */
  }
}

/** Stable-enough id without pulling in a dep (WebCrypto where available). */
function newId(): string {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

interface FoldersState extends Persisted {
  /** Create a folder. Colour defaults to the next one in the palette so a fresh set
   *  of folders reads as distinct without the user having to pick each time. */
  create: (name: string, color?: FolderColor) => LibraryFolder;
  rename: (id: string, name: string) => void;
  recolor: (id: string, color: FolderColor) => void;
  toggleFavorite: (id: string) => void;
  /** Delete a folder; everything inside it — documents and subfolders — moves up a
   *  level, to its parent or the root (files untouched). */
  remove: (id: string) => void;
  /** File a document into a folder, or null to move it back to the root. */
  assign: (docKey: string, folderId: string | null) => void;
  /** Nest a folder inside another (drag it onto a folder), or null to move it to the
   *  root. A move that would cycle — into itself or its own descendant — is refused. */
  moveFolder: (id: string, parentId: string | null) => void;
  /** Drop any folder membership for a document that no longer exists (deleted). */
  forget: (docKey: string) => void;
  /** Record a view's hand-sorted item order (folders and documents in one sequence). */
  reorder: (scope: string, ids: string[]) => void;
}

export const useLibraryFolders = create<FoldersState>((set, get) => ({
  ...load(),

  create: (name, color) => {
    const folders = get().folders;
    const folder: LibraryFolder = {
      id: newId(),
      name: name.trim() || "Untitled folder",
      color: color ?? FOLDER_COLORS[folders.length % FOLDER_COLORS.length],
      createdAt: Date.now(),
    };
    const next = { folders: [...folders, folder], membership: get().membership, order: get().order };
    save(next);
    set(next);
    return folder;
  },

  rename: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const folders = get().folders.map((f) => (f.id === id ? { ...f, name: trimmed } : f));
    save({ folders, membership: get().membership, order: get().order });
    set({ folders });
  },

  recolor: (id, color) => {
    const folders = get().folders.map((f) => (f.id === id ? { ...f, color } : f));
    save({ folders, membership: get().membership, order: get().order });
    set({ folders });
  },

  toggleFavorite: (id) => {
    const folders = get().folders.map((f) => (f.id === id ? { ...f, favorite: !f.favorite } : f));
    save({ folders, membership: get().membership, order: get().order });
    set({ folders });
  },

  remove: (id) => {
    const all = get().folders;
    // A locked folder is the app's, not the player's. Refused here rather than only in
    // the UI, so no menu, bulk action or future caller can delete it by accident.
    if (all.find((f) => f.id === id)?.locked) return;
    // Contents move up a level: the deleted folder's documents and subfolders land in
    // its parent — or the root for a top-level folder — instead of vanishing.
    const up = liveParentId(all, all.find((f) => f.id === id) ?? { id });
    const folders = all
      .filter((f) => f.id !== id)
      .map((f) => (f.parentId === id ? { ...f, parentId: up ?? undefined } : f));
    const membership: Record<string, string> = {};
    for (const [k, v] of Object.entries(get().membership)) {
      if (v !== id) membership[k] = v;
      else if (up) membership[k] = up;
    }
    // …and the folder's own hand-sorted order, plus its tile's place in every other view.
    const rest: Record<string, string[]> = {};
    for (const [scope, ids] of Object.entries(get().order)) if (scope !== id) rest[scope] = ids;
    const order = forgetFromOrders(rest, folderItemId(id));
    save({ folders, membership, order });
    set({ folders, membership, order });
  },

  assign: (docKey, folderId) => {
    const membership = { ...get().membership };
    if (folderId == null) delete membership[docKey];
    else membership[docKey] = folderId;
    // The document keeps its slot in whichever view it came from: if it is moved back
    // out later, applyOrder puts it straight back where the user had it.
    save({ folders: get().folders, membership, order: get().order });
    set({ membership });
  },

  moveFolder: (id, parentId) => {
    const all = get().folders;
    const cur = all.find((f) => f.id === id);
    if (!cur || (cur.parentId ?? null) === parentId) return;
    if (!canNest(all, id, parentId)) return;
    // Like assign, the folder keeps its slot in the view it came from — moved back out
    // later, applyOrder puts it straight back where the user had it.
    const folders = all.map((f) => (f.id === id ? { ...f, parentId: parentId ?? undefined } : f));
    save({ folders, membership: get().membership, order: get().order });
    set({ folders });
  },

  forget: (docKey) => {
    const membership = { ...get().membership };
    delete membership[docKey];
    const order = forgetFromOrders(get().order, docKey);
    save({ folders: get().folders, membership, order });
    set({ membership, order });
  },

  reorder: (scope, ids) => {
    const order = { ...get().order, [scope]: ids };
    save({ folders: get().folders, membership: get().membership, order });
    set({ order });
  },
}));
