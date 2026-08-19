import { create } from "zustand";
import { canNest, liveParentId } from "../library/folderNest.ts";
import { folderItemId, forgetFromOrders } from "../library/libraryOrder.ts";
import { accountScope, scopedKey } from "./accountScope.ts";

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
 * Persisted to localStorage, ACCOUNT-SCOPED, and backed up to the account: the shelf
 * sync (library/shelf/) uploads this so the folders a player built follow them to their
 * next device. Two consequences worth knowing:
 *
 *  - **Every mutator stamps what it touched.** A merge on the other device has to decide
 *    which of two versions of one entry is newer, and it can only do that if each entry
 *    carries when it last changed. A removal leaves a GRAVE — a stamp with nothing behind
 *    it — because without one, merging two devices is a union and a deleted folder is
 *    handed straight back by whichever device still has it.
 *  - **Scoped, so a shared device keeps two players' libraries apart.** This used to be a
 *    bare global key, which was survivable while it never left the device; it stops being
 *    survivable the moment it is uploaded to an account.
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

/** When each entry of a slice last changed (or was removed). Entry id -> epoch ms. */
export type FolderStamps = Record<string, number>;

/** The three slices this store owns, stamped in parallel with the data itself. Parallel
 *  maps rather than a field on each entry so `membership` and `order` — which hold bare
 *  strings and arrays — can be stamped the same way folders are. */
export interface FolderMarks {
  folders: FolderStamps;
  membership: FolderStamps;
  order: FolderStamps;
}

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
  /** When each entry above last changed, for the account merge. */
  stamps: FolderMarks;
  /** When an entry was removed, so the merge's union can't resurrect it. */
  graves: FolderMarks;
}

const emptyMarks = (): FolderMarks => ({ folders: {}, membership: {}, order: {} });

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

/** Same defensiveness for the stamp maps, which an older build never wrote at all. */
function readMarks(raw: unknown): FolderMarks {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = emptyMarks();
  for (const slice of ["folders", "membership", "order"] as const) {
    const map = src[slice];
    if (!map || typeof map !== "object") continue;
    for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) out[slice][k] = v;
    }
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
    const raw = JSON.parse(localStorage.getItem(scopedKey(KEY)) || "{}") as Partial<Persisted>;
    return {
      folders: withFundamentals(Array.isArray(raw.folders) ? raw.folders : []),
      membership: raw.membership && typeof raw.membership === "object" ? raw.membership : {},
      order: readOrder(raw.order),
      stamps: readMarks(raw.stamps),
      graves: readMarks(raw.graves),
    };
  } catch {
    return { folders: withFundamentals([]), membership: {}, order: {}, stamps: emptyMarks(), graves: emptyMarks() };
  }
}

function save(state: Persisted): void {
  try {
    localStorage.setItem(
      scopedKey(KEY),
      JSON.stringify({
        folders: state.folders,
        membership: state.membership,
        order: state.order,
        stamps: state.stamps,
        graves: state.graves,
      }),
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

/** Which entries a mutation touched, by slice — folded into `stamps` (still there) or
 *  `graves` (gone) at the moment it is persisted. */
type Touched = Partial<Record<keyof FolderMarks, readonly string[]>>;

const copyMarks = (m: FolderMarks): FolderMarks => ({
  folders: { ...m.folders },
  membership: { ...m.membership },
  order: { ...m.order },
});

/** Stamp `touched` in `marks` and clear those same keys from `opposite`. A key that
 *  reappears (re-filed after being cleared) drops its grave, and vice-versa, so an entry
 *  is never both alive and buried — which would leave the merge's answer depending on
 *  which of the two maps it happened to consult. Both maps are copies: nothing in the
 *  live state is edited in place. */
function stamp(marks: FolderMarks, opposite: FolderMarks, touched: Touched, now: number): void {
  for (const [slice, ids] of Object.entries(touched) as [keyof FolderMarks, readonly string[]][]) {
    for (const id of ids) {
      marks[slice][id] = now;
      delete opposite[slice][id];
    }
  }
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
  /** Replace everything with the account's merged copy (library/shelf). Persists as it
   *  goes: the merge is the new truth on this device, not a view of it. */
  hydrate: (next: Persisted) => void;
}

export const useLibraryFolders = create<FoldersState>((set, get) => {
  /**
   * Persist a change together with the stamps it earns.
   *
   * Every mutator goes through here rather than calling `save` itself, so a new one
   * cannot forget to stamp — an unstamped edit reads to the other device as having
   * happened at the dawn of time and quietly loses every merge it takes part in.
   */
  const commit = (patch: Partial<Persisted>, touched: Touched, buried: Touched = {}): void => {
    const now = Date.now();
    const cur = get();
    const stamps = copyMarks(cur.stamps);
    const graves = copyMarks(cur.graves);
    stamp(graves, stamps, buried, now);
    stamp(stamps, graves, touched, now);
    const next: Persisted = {
      folders: patch.folders ?? cur.folders,
      membership: patch.membership ?? cur.membership,
      order: patch.order ?? cur.order,
      stamps,
      graves,
    };
    save(next);
    set(next);
  };

  return {
    ...load(),

    create: (name, color) => {
      const folders = get().folders;
      const folder: LibraryFolder = {
        id: newId(),
        name: name.trim() || "Untitled folder",
        color: color ?? FOLDER_COLORS[folders.length % FOLDER_COLORS.length],
        createdAt: Date.now(),
      };
      commit({ folders: [...folders, folder] }, { folders: [folder.id] });
      return folder;
    },

    rename: (id, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      commit(
        { folders: get().folders.map((f) => (f.id === id ? { ...f, name: trimmed } : f)) },
        { folders: [id] },
      );
    },

    recolor: (id, color) => {
      commit(
        { folders: get().folders.map((f) => (f.id === id ? { ...f, color } : f)) },
        { folders: [id] },
      );
    },

    toggleFavorite: (id) => {
      commit(
        { folders: get().folders.map((f) => (f.id === id ? { ...f, favorite: !f.favorite } : f)) },
        { folders: [id] },
      );
    },

    remove: (id) => {
      const all = get().folders;
      // A locked folder is the app's, not the player's. Refused here rather than only in
      // the UI, so no menu, bulk action or future caller can delete it by accident.
      if (all.find((f) => f.id === id)?.locked) return;
      // Contents move up a level: the deleted folder's documents and subfolders land in
      // its parent — or the root for a top-level folder — instead of vanishing.
      const up = liveParentId(all, all.find((f) => f.id === id) ?? { id });
      const reparented: string[] = [];
      const folders = all
        .filter((f) => f.id !== id)
        .map((f) => {
          if (f.parentId !== id) return f;
          reparented.push(f.id);
          return { ...f, parentId: up ?? undefined };
        });
      const membership: Record<string, string> = {};
      const refiled: string[] = [];
      const unfiled: string[] = [];
      for (const [k, v] of Object.entries(get().membership)) {
        if (v !== id) membership[k] = v;
        else if (up) {
          membership[k] = up;
          refiled.push(k);
        } else unfiled.push(k); // to the root, which is the absence of an entry
      }
      // …and the folder's own hand-sorted order, plus its tile's place in every other view.
      const rest: Record<string, string[]> = {};
      for (const [scope, ids] of Object.entries(get().order)) if (scope !== id) rest[scope] = ids;
      const order = forgetFromOrders(rest, folderItemId(id));
      const touchedOrder = Object.keys(order).filter((s) => order[s] !== get().order[s]);
      commit(
        { folders, membership, order },
        { folders: reparented, membership: refiled, order: touchedOrder },
        { folders: [id], membership: unfiled, order: [id] },
      );
    },

    assign: (docKey, folderId) => {
      const membership = { ...get().membership };
      const had = docKey in membership;
      if (folderId == null) delete membership[docKey];
      else membership[docKey] = folderId;
      // The document keeps its slot in whichever view it came from: if it is moved back
      // out later, applyOrder puts it straight back where the user had it.
      //
      // Moving a document to the ROOT is a removal from the membership map, so it needs a
      // grave: without one the other device's "it's in Bach" would win by simply still
      // existing, and the piece would jump back into the folder it was dragged out of.
      commit(
        { membership },
        folderId == null ? {} : { membership: [docKey] },
        folderId == null && had ? { membership: [docKey] } : {},
      );
    },

    moveFolder: (id, parentId) => {
      const all = get().folders;
      const cur = all.find((f) => f.id === id);
      if (!cur || (cur.parentId ?? null) === parentId) return;
      if (!canNest(all, id, parentId)) return;
      // Like assign, the folder keeps its slot in the view it came from — moved back out
      // later, applyOrder puts it straight back where the user had it.
      commit(
        { folders: all.map((f) => (f.id === id ? { ...f, parentId: parentId ?? undefined } : f)) },
        { folders: [id] },
      );
    },

    forget: (docKey) => {
      const membership = { ...get().membership };
      const had = docKey in membership;
      delete membership[docKey];
      const order = forgetFromOrders(get().order, docKey);
      const touchedOrder = Object.keys(order).filter((s) => order[s] !== get().order[s]);
      commit({ membership, order }, { order: touchedOrder }, had ? { membership: [docKey] } : {});
    },

    reorder: (scope, ids) => {
      commit({ order: { ...get().order, [scope]: ids } }, { order: [scope] });
    },

    hydrate: (next) => {
      const merged: Persisted = { ...next, folders: withFundamentals(next.folders) };
      save(merged);
      set(merged);
    },
  };
});

/**
 * Follow the signed-in account.
 *
 * `reload` re-reads this account's bucket on a scope switch. `absorbAnon` folds in what
 * was organised before signing in — a union, account-first: someone who arranged their
 * library and then made an account keeps the arrangement, and an account that already had
 * folders does not have them overwritten by a stranger's device.
 */
accountScope.register({
  reload: () => {
    useLibraryFolders.setState(load());
  },
  absorbAnon: (readAnon) => {
    let anon: Partial<Persisted>;
    try {
      anon = JSON.parse(readAnon(KEY) || "{}") as Partial<Persisted>;
    } catch {
      return;
    }
    const cur = useLibraryFolders.getState();
    const byId = new Map(cur.folders.map((f) => [f.id, f] as const));
    for (const f of Array.isArray(anon.folders) ? anon.folders : []) {
      if (!byId.has(f.id)) byId.set(f.id, f);
    }
    const anonMarks = readMarks(anon.stamps);
    const keepNew = (mine: Record<string, unknown>, theirs: Record<string, unknown> | undefined) => ({
      ...(theirs ?? {}),
      ...mine,
    });
    useLibraryFolders.getState().hydrate({
      folders: [...byId.values()],
      membership: keepNew(cur.membership, anon.membership) as Record<string, string>,
      order: keepNew(cur.order, readOrder(anon.order)) as Record<string, string[]>,
      stamps: {
        folders: keepNew(cur.stamps.folders, anonMarks.folders) as FolderStamps,
        membership: keepNew(cur.stamps.membership, anonMarks.membership) as FolderStamps,
        order: keepNew(cur.stamps.order, anonMarks.order) as FolderStamps,
      },
      graves: cur.graves,
    });
  },
});
