import { create } from "zustand";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { base64FromBytes, bytesFromBase64 } from "./base64.ts";
import { deleteFileAt, readFileBytes } from "./fileBytes.ts";
import { dropCover } from "../library/covers.ts";
import { dropDocPages } from "../library/pageStore.ts";
import { deleteRecordingAudio } from "../library/recordingAudio.ts";
import { parseRecordings, recordingsKey } from "../library/recordings.ts";
import {
  dropHeldStateExcept,
  holdScanState,
  liveHoldStore,
  moveHeldState,
  restoreScanState,
} from "../library/scanHold.ts";
import { notePiece } from "../library/shelf/shelfPieces.ts";
import { accountScope, scopeSuffix } from "./accountScope.ts";

/**
 * Imported score files a player pulled into the app — Stage 1 is PDF scans brought
 * in from IMSLP (view-only; they're scans, not notation, so they're never graded).
 *
 * Storage mirrors useDownloads' two-tier pin (native filesystem, web Cache-Storage
 * fallback), with two differences that matter:
 *  - BINARY, not text: PDFs are written/read as base64 (Filesystem writes/reads
 *    base64 when the `encoding` option is omitted). Routing bytes through the
 *    UTF-8 text path would corrupt them.
 *  - CONTENT-ADDRESSED: the file is keyed by a hash of its own bytes, so the same
 *    IMSLP scan imported twice dedups to one file — and that stable id is the join
 *    key annotations and setlists (later stages) hang off, so a re-import inherits
 *    its markings instead of orphaning them.
 *
 * MusicXML/MXL captures do NOT live here — they re-enter the existing server import
 * pipeline and become real gradeable pieces (see library/importCapture.ts).
 */
const LIST_KEY = "tentacle.imports";
/**
 * Rows a sign-out set aside because the account had not taken their bytes. Unlike the
 * list, this key is ACCOUNT-SCOPED (state/accountScope LIBRARY_BASES): the list is the
 * device's, and a scan left in it would be the next person's tile, so a scan that only
 * this device holds is moved out of the list and under the account's own name instead,
 * where clearAccount leaves it while the library hold stands. The bytes stay where they
 * are (the purge spares them by id — `purgePinnedExcept`), and the rows go back in the
 * list the next time that account's scope is active AND the anonymous claim, if one is
 * asked, has been answered (see the scope registration at the end of this file).
 *
 * The scan's take list and page plan go with the row, under the same name
 * (library/scanHold): they are keyed by the content hash alone, and the hash is shared
 * by everyone who imports the same file, so left in place for the next account they
 * would be one student's practice audio in another's panel. Parking moves them under
 * the account; unparking moves them back.
 */
const HELD_KEY = "tentacle.imports.held";
const FS_FOLDER = "tentacle-imports";
const CACHE = "tentacle-imports-v1";
const native = Capacitor.isNativePlatform();

export interface SavedImport {
  /** Content hash of the file bytes — the stable, dedup-able id + annotation join key. */
  id: string;
  /** Stage 1 stores PDF scans only; MusicXML captures go to the server import path. */
  kind: "pdf";
  title: string;
  composer?: string | null;
  /** Provenance: "imslp" for an IMSLP capture, "file" for a plain device file. */
  source: string;
  ext_id?: string | null;
  /** The IMSLP work this came from, if any (provenance for a later "re-open on IMSLP"). */
  workUid?: string | null;
  externalUrl?: string | null;
  license?: string | null;
  byteSize: number;
  pageCount: number;
  /** First-page intrinsic size (PDF points) — the fixed reference frame Stage-2
   *  annotations normalise against, recorded now so they aren't boxed out later. */
  intrinsicW: number;
  intrinsicH: number;
  addedAt: number;
}

// --- pure, testable helpers -------------------------------------------------

/** Re-exported from `state/base64.ts`, which the reader's page cache shares (it stores its
 *  page JPEGs through the same Capacitor Filesystem base64 path). Kept exported here so every
 *  existing caller — and this module's own tests — keep importing them from where they have
 *  always lived. */
export { base64FromBytes, bytesFromBase64 };

/** Content hash of the bytes (SHA-256 hex where WebCrypto is available — Capacitor's
 *  custom scheme is a secure context — else a fast FNV-1a fallback). Used as the id,
 *  so it must be stable across sessions/devices for the same file. */
export async function hashBytes(bytes: Uint8Array): Promise<string> {
  try {
    // Copy into a fresh ArrayBuffer-backed view so the digest input is a plain
    // BufferSource (not the widened Uint8Array<ArrayBufferLike>).
    const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
    return (h >>> 0).toString(16).padStart(8, "0");
  }
}

// --- persistence ------------------------------------------------------------

function loadList(): SavedImport[] {
  try {
    return JSON.parse(localStorage.getItem(LIST_KEY) || "[]") as SavedImport[];
  } catch {
    return [];
  }
}
function saveList(list: SavedImport[]): void {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
  } catch {
    /* storage full / unavailable — the pinned files still cover offline reads */
  }
}

/** The rows set aside under `key` (see HELD_KEY), or none. */
function loadHeld(key: string): SavedImport[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || "[]") as unknown;
    return Array.isArray(rows) ? (rows as SavedImport[]) : [];
  } catch {
    return [];
  }
}

/** The rows a sign-out set aside for `username`. */
export function parkedScans(username: string): SavedImport[] {
  return loadHeld(HELD_KEY + scopeSuffix(username));
}

/** The parked scan ids of `username` as a set — the shape the holds are keyed by. */
const parkedIdsOf = (username: string): Set<string> => new Set(parkedScans(username).map((d) => d.id));

/**
 * Every scan set aside on this device, whoever it waits for — what the purge must
 * spare. EVERY account's, not the one signing out: the folder is shared, and a purge
 * on behalf of one account (or of the anonymous claim answered "no") that removed it
 * wholesale would take the only copy of a scan still waiting for another.
 */
export function allParkedScanIds(): Set<string> {
  const ids = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key === null || (key !== HELD_KEY && !key.startsWith(HELD_KEY + "::"))) continue;
      for (const row of loadHeld(key)) ids.add(row.id);
    }
  } catch {
    /* storage unavailable — nothing is set aside */
  }
  return ids;
}

/**
 * The same, kept apart by the account each scan waits for — for the stores that are
 * held PER ACCOUNT (the marks, and the take list and plan library/scanHold moves), where
 * "spared" has to mean "spared for its owner" or one account's copy is kept on another's
 * behalf. The bare key, if a build ever wrote one, belongs to nobody and is not here.
 */
export function parkedScanIdsByOwner(): Map<string, Set<string>> {
  const prefix = HELD_KEY + "::u:";
  const byOwner = new Map<string, Set<string>>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key === null || !key.startsWith(prefix)) continue;
      let owner: string;
      try {
        owner = decodeURIComponent(key.slice(prefix.length));
      } catch {
        continue; // a suffix nothing of ours wrote
      }
      const ids = byOwner.get(owner) ?? new Set<string>();
      for (const row of loadHeld(key)) ids.add(row.id);
      if (ids.size) byOwner.set(owner, ids);
    }
  } catch {
    /* storage unavailable — nothing is set aside */
  }
  return byOwner;
}

/**
 * Split the list into the rows to set aside and the rows to keep — pure, so the rule
 * is testable: a row is parked when it is in `ids`, and parked rows come back in the
 * order they were listed.
 */
export function splitParked(
  list: readonly SavedImport[],
  ids: ReadonlySet<string>,
): { parked: SavedImport[]; rest: SavedImport[] } {
  return { parked: list.filter((d) => ids.has(d.id)), rest: list.filter((d) => !ids.has(d.id)) };
}

/** Put set-aside rows back at the front of the list, without duplicating one that has
 *  been re-imported in the meantime (the id is the content hash, so that is the same
 *  scan and the live row wins). */
export function unparkInto(list: readonly SavedImport[], parked: readonly SavedImport[]): SavedImport[] {
  const present = new Set(list.map((d) => d.id));
  return [...parked.filter((d) => !present.has(d.id)), ...list];
}

const fileFor = (id: string): string => `${FS_FOLDER}/${id}.pdf`;

/** The pinned files to delete when `keep` must survive — pure, so the rule that spares a
 *  parked scan's bytes is testable without a filesystem. Entries are the folder's file
 *  names (`<id>.pdf`) on native and the cache bucket's keys (`<id>`) on the web. */
export function pinnedToPurge(names: readonly string[], keep: ReadonlySet<string>): string[] {
  return names.filter((n) => !keep.has(n.endsWith(".pdf") ? n.slice(0, -4) : n));
}

/**
 * Erase every pinned file except the scans in `keep` — the sign-out purge's lane when a
 * library hold stands. With nothing to keep the caller removes the folder outright; this
 * exists because a folder that holds the only copy of a held scan cannot be rmdir'd, and
 * the file names are the only index of what is in it.
 */
export async function purgePinnedExcept(keep: ReadonlySet<string>): Promise<void> {
  if (native) {
    let names: string[] = [];
    try {
      const dir = await Filesystem.readdir({ path: FS_FOLDER, directory: Directory.Data });
      names = dir.files.map((f) => f.name);
    } catch {
      return; // never created, or FS unavailable — nothing pinned to leak
    }
    for (const name of pinnedToPurge(names, keep)) {
      await deleteFileAt(`${FS_FOLDER}/${name}`, Directory.Data);
    }
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    const keys = (await store.keys()).map((r) => r.url.split("/").pop() ?? "");
    for (const key of pinnedToPurge(keys, keep)) await store.delete(key);
  } catch {
    /* no Cache Storage here */
  }
}

async function bucket(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE);
  } catch {
    return null;
  }
}

/** Pin the file bytes durably (base64). Returns false if nothing could be stored,
 *  so the caller never reports a false "imported". */
async function pinBytes(id: string, base64: string): Promise<boolean> {
  if (native) {
    try {
      await Filesystem.writeFile({
        path: fileFor(id),
        data: base64, // no `encoding` → Capacitor writes the base64 as raw bytes
        directory: Directory.Data,
        recursive: true,
      });
      return true;
    } catch {
      return false;
    }
  }
  const store = await bucket();
  if (!store) return false;
  try {
    const body = bytesFromBase64(base64);
    await store.put(id, new Response(body, { headers: { "Content-Type": "application/pdf" } }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Pin a file that is ALREADY on the device, by copying it — no bytes cross the bridge.
 *
 * This is the counterpart to `readFileBytes`: an IMSLP download or a shared PDF arrives as a
 * file, and `pinBytes` would make the app turn it into a 53 MB base64 string just to hand it
 * back to the native side to be written out again. `Filesystem.copy` moves the same file with
 * nothing in between, which is what keeps a big scan from taking the app down at the moment
 * it is saved.
 *
 * Off native there is no file to copy (imports live in Cache Storage), so read and pin.
 */
async function pinFile(id: string, srcUri: string): Promise<boolean> {
  if (!native) {
    const bytes = await readFileBytes(srcUri);
    return bytes ? pinBytes(id, base64FromBytes(bytes)) : false;
  }
  try {
    await Filesystem.mkdir({ path: FS_FOLDER, directory: Directory.Data, recursive: true });
  } catch {
    /* already there */
  }
  // `copy` refuses an occupied destination. A stale file with no list row behind it would
  // otherwise make every re-import of that scan fail for good.
  await deleteFileAt(fileFor(id), Directory.Data);
  try {
    await Filesystem.copy({ from: srcUri, to: fileFor(id), toDirectory: Directory.Data });
    return true;
  } catch {
    return false;
  }
}

/**
 * Pin a COPY of a file this store already holds, under a second id.
 *
 * The Library's duplicate used to read the original back as base64 and hand it straight to
 * `pinBytes` — the whole scan through the bridge twice, which is exactly the path `pinFile`
 * exists to avoid. Copying is the same trick one step over: on native the file never enters
 * JS at all. Off native there is no file, so the stored response is re-put as it stands.
 */
async function pinCopy(fromId: string, id: string): Promise<boolean> {
  if (!native) {
    const store = await bucket();
    if (!store) return false;
    try {
      const r = await store.match(fromId);
      if (!r) return false;
      await store.put(id, new Response(await r.blob(), { headers: { "Content-Type": "application/pdf" } }));
      return true;
    } catch {
      return false;
    }
  }
  try {
    await Filesystem.mkdir({ path: FS_FOLDER, directory: Directory.Data, recursive: true });
  } catch {
    /* already there */
  }
  // Same occupied-destination rule as `pinFile`.
  await deleteFileAt(fileFor(id), Directory.Data);
  try {
    await Filesystem.copy({
      from: fileFor(fromId),
      directory: Directory.Data,
      to: fileFor(id),
      toDirectory: Directory.Data,
    });
    return true;
  } catch {
    return false;
  }
}

async function readBytesBase64(id: string): Promise<string | null> {
  if (native) {
    try {
      const r = await Filesystem.readFile({ path: fileFor(id), directory: Directory.Data });
      return typeof r.data === "string" ? r.data : null;
    } catch {
      return null;
    }
  }
  const store = await bucket();
  if (!store) return null;
  const r = await store.match(id);
  if (!r) return null;
  return base64FromBytes(new Uint8Array(await r.arrayBuffer()));
}

/** The pinned file's bytes, read straight out of storage. Prefer this over `readBase64`
 *  wherever the caller only wants bytes: it skips the encode/decode pair entirely, which on
 *  a big scan is the difference between opening and freezing. */
async function readBytesRaw(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  if (native) return readFileBytes(fileFor(id), Directory.Data);
  const store = await bucket();
  if (!store) return null;
  const r = await store.match(id);
  if (!r) return null;
  return new Uint8Array(await r.arrayBuffer());
}

async function deletePinned(id: string): Promise<void> {
  if (native) {
    try {
      await Filesystem.deleteFile({ path: fileFor(id), directory: Directory.Data });
    } catch {
      /* already gone */
    }
    return;
  }
  const store = await bucket();
  if (store) await store.delete(id);
}

interface ImportsState {
  list: SavedImport[];
  has: (id: string) => boolean;
  /** Pin the bytes and record the import. Returns the saved row, or null if the
   *  bytes couldn't be stored (so the caller can report a real failure). Re-adding
   *  an existing id just moves it to the front (content-addressed dedup). */
  add: (meta: Omit<SavedImport, "addedAt">, base64: string) => Promise<SavedImport | null>;
  /** Same, for a file the device ALREADY holds (a download, a shared PDF): the file is
   *  copied into place rather than pushed through the bridge as base64. Use this whenever a
   *  path is available — `add` only for bytes that were made here in JS. */
  addFile: (meta: Omit<SavedImport, "addedAt">, srcUri: string) => Promise<SavedImport | null>;
  /** Same again, for a copy of a scan this store ALREADY holds — the Library's duplicate.
   *  The bytes are copied where they lie, so duplicating a 50 MB scan costs no base64. */
  addCopy: (meta: Omit<SavedImport, "addedAt">, fromId: string) => Promise<SavedImport | null>;
  /** Rename a saved scan. The title is trimmed; an empty result is a no-op so a doc can
   *  never lose its name. No-op too if the id isn't present. Persists + notifies subscribers,
   *  so the library grid and any open reader re-derive the new name. */
  rename: (id: string, title: string) => void;
  /**
   * Record how many pages a saved scan SHOWS.
   *
   * The bytes are unchanged — this follows a page arrangement (see `library/reader/pagePlan.ts`),
   * where the file still holds every page but the reader shows ten of twelve. The library card,
   * the board and the export all read this count, and leaving it at the file's would make a
   * re-arranged scan advertise pages nobody can turn to. No-op for an unknown id or a count
   * that is already right, so it never causes a pointless re-render.
   */
  setPageCount: (id: string, pageCount: number) => void;
  remove: (id: string) => Promise<void>;
  /**
   * Set aside the scans in `ids` for the signed-in account (see HELD_KEY): out of the
   * device's list, under the account's own scope, bytes left in place. The sign-out's
   * move for a scan the account has not taken — called while the scope is still that
   * account's, BEFORE it switches back to anonymous, or the rows land under the wrong name.
   */
  park: (ids: ReadonlySet<string>) => void;
  /** The imported file's bytes as base64 for a reader (pdf.js), or null if missing. */
  readBase64: (id: string) => Promise<string | null>;
  /** The imported file's raw bytes, or null if missing. Cheaper than `readBase64` by two
   *  full copies of the file and a per-byte loop — prefer it unless base64 is what's wanted. */
  readBytes: (id: string) => Promise<Uint8Array<ArrayBuffer> | null>;
}

export const useImports = create<ImportsState>((set, get) => {
  /**
   * The row as the account's shelf manifest holds it — the piece another device
   * lists, files in a folder and names its tile from (library/shelf/).
   *
   * Shared by every path that changes something the manifest carries, because the
   * manifest is not refreshed anywhere else: `notePiece` fires on add and on
   * pullScan, and the backfill is once per account. A change that skips this is
   * therefore permanent — the other device's tile keeps the old title for ever,
   * and tapping it downloads the pages and saves the local row under that title,
   * so the edit is lost on the renaming device too.
   */
  const shelfPiece = (row: SavedImport) => ({
    key: `scan:${row.id}`,
    kind: "pdf" as const,
    title: row.title,
    composer: row.composer,
    addedAt: row.addedAt,
    scan: row,
  });

  /** File the row once its bytes are pinned. Shared by both pin routes so an import records
   *  itself identically whether it arrived as bytes or as a file. */
  const record = (meta: Omit<SavedImport, "addedAt">): SavedImport => {
    const row: SavedImport = { ...meta, addedAt: Date.now() };
    const list = [row, ...get().list.filter((d) => d.id !== meta.id)];
    saveList(list);
    set({ list });
    if (!native) void navigator.storage?.persist?.();
    // Tell the account this piece is on its shelf. The bytes stay here — they are the
    // device's, and far too big to ship — but the other device can now list the piece,
    // keep it in the folder it was filed in, and recognise it instantly if the same PDF
    // is ever imported there (the id is a hash of the file). See library/shelf/.
    notePiece(shelfPiece(row), row.addedAt);
    return row;
  };

  /**
   * Whether the file for `id` is already on the device — listed here, or set aside for an
   * account that signed out with it un-uploaded (HELD_KEY, any account's). The file is
   * content-addressed, one per hash, so in either case the bytes an import would pin are
   * the bytes already there: pinning again would at best rewrite them and at worst — the
   * native pin deletes before it copies, because `copy` refuses an occupied destination —
   * take the only copy another account is waiting on if the write then failed.
   */
  const pinned = (id: string): boolean => get().has(id) || allParkedScanIds().has(id);

  return {
    list: loadList(),
    has: (id) => get().list.some((d) => d.id === id),

    add: async (meta, base64) => {
      if (!pinned(meta.id) && !(await pinBytes(meta.id, base64))) return null;
      return record(meta);
    },

    addFile: async (meta, srcUri) => {
      if (!pinned(meta.id) && !(await pinFile(meta.id, srcUri))) return null;
      return record(meta);
    },

    addCopy: async (meta, fromId) => {
      if (!pinned(meta.id) && !(await pinCopy(fromId, meta.id))) return null;
      return record(meta);
    },

    rename: (id, title) => {
      const next = title.trim();
      if (!next) return;
      const cur = get().list;
      const idx = cur.findIndex((d) => d.id === id);
      // Missing id, or the name is already what was asked for — no new array, no re-render.
      if (idx < 0 || cur[idx].title === next) return;
      const list = cur.map((d, i) => (i === idx ? { ...d, title: next } : d));
      saveList(list);
      set({ list });
      // Re-note the piece so the typed name reaches the account. Stamped NOW, not
      // with the row's addedAt: the manifest merges last-writer-wins by stamp, and
      // a rename carrying the import's original stamp would lose to the entry it
      // is meant to replace.
      notePiece(shelfPiece(list[idx]));
    },

    setPageCount: (id, pageCount) => {
      if (!Number.isInteger(pageCount) || pageCount < 1) return;
      const cur = get().list;
      const idx = cur.findIndex((d) => d.id === id);
      if (idx < 0 || cur[idx].pageCount === pageCount) return;
      const list = cur.map((d, i) => (i === idx ? { ...d, pageCount } : d));
      saveList(list);
      set({ list });
      // The count rides in the manifest's copy of the row, so a re-arranged scan
      // that skipped this went on advertising pages nobody can turn to on every
      // other device — same gap as rename above.
      notePiece(shelfPiece(list[idx]));
    },

    remove: async (id) => {
      // The file is one per hash, shared with every account that has this scan parked
      // (HELD_KEY): for them it is the only copy there is, un-uploaded, waiting for their
      // next sign-in. Removing the row is this account's business; the bytes go only when
      // the last account holding them lets go — the purge after a sign-out with nothing
      // parked for the id, or a remove by the account that had it parked and got it back.
      // Everything else below is this account's own: its rendered pages and cover (caches,
      // re-drawn on the next open), and its takes under the bare key (a parked account's
      // are held under its own name — library/scanHold).
      if (!allParkedScanIds().has(id)) await deletePinned(id);
      // The reader caches this scan's rendered pages on disk (tens of MB for a big one), keyed
      // by this same content hash. Deleting the score has to take them with it, or the pixels
      // of a document nobody can open any more sit there until the cache's budget evicts them.
      await dropDocPages(id);
      // Same reasoning for the board's cover — one more picture of a piece that is gone.
      await dropCover(id);
      // Its practice takes hang off the same content hash: the audio blobs sit in IndexedDB
      // keyed by take id, reachable only through the take list stored under this score. A
      // deleted score has to take them along — otherwise every take's audio is stranded for
      // ever: invisible, unplayable, and unbounded.
      try {
        const key = recordingsKey(id);
        for (const take of parseRecordings(localStorage.getItem(key))) {
          await deleteRecordingAudio(take.id);
        }
        localStorage.removeItem(key);
      } catch {
        /* storage unavailable — nothing to clean */
      }
      const list = get().list.filter((d) => d.id !== id);
      saveList(list);
      set({ list });
    },

    park: (ids) => {
      const { parked, rest } = splitParked(get().list, ids);
      if (!parked.length) return;
      const key = accountScope.scopedKey(HELD_KEY);
      try {
        // Rows an earlier sign-out parked and this session never unparked (a scope that was
        // never switched back to) are kept, not overwritten.
        localStorage.setItem(key, JSON.stringify(unparkInto(loadHeld(key), parked)));
      } catch {
        return; // storage full or gone — there is nowhere to set them aside
      }
      // The rows are the account's now; so are their take lists and page plans. Under
      // the bare hash key they would be the next account's the moment it imported the
      // same file (library/scanHold). Parking runs signed in, so the owner is there.
      const owner = accountScope.owner();
      const store = liveHoldStore();
      if (owner !== null && store) holdScanState(store, owner, parked.map((d) => d.id));
      saveList(rest);
      set({ list: rest });
    },

    readBase64: (id) => readBytesBase64(id),
    readBytes: (id) => readBytesRaw(id),
  };
});

/**
 * The imported library is part of the anonymous pile, so the claim has to name it.
 *
 * These keys are content hashes, not scopes — deliberately, so a re-import inherits its
 * markings and takes (see the header) — which means they are NOT moved by a sign-in and
 * there is nothing here to absorb. But they are handed to whoever signs in next: the
 * Library lists the previous student's scans, their practice audio plays, and the first
 * shelf sync files them into that account's manifest and uploads the PDFs to its scan
 * storage (library/shelf/). On a shared class iPad that is one child's work becoming
 * another's, and until now it happened without a question being asked. Counting them puts
 * it in the prompt; answering "no, it isn't mine" runs the same purge sign-out does.
 *
 * Imported lazily on that one path, like useCommunityAuth's sign-out purge, so auth and
 * this store don't pull the whole library into their module graph.
 */
/**
 * The scope the store last reloaded for — what lets `reload` tell a switch between two
 * accounts from a sign-in over the anonymous device. Starts as whatever scope the app
 * booted into; the manager reloads nothing at boot.
 */
let reloadedFor: string | null = accountScope.owner();

/**
 * Put the rows a sign-out set aside for the active account back in the list, and spend
 * the held copy. The shelf sync is told the way an import tells it (the same window
 * event), so a sweep sends the bytes without waiting for the next launch. Nothing waits
 * under the anonymous scope — parking runs signed in — so there the call is a no-op.
 */
function unpark(): void {
  const owner = accountScope.owner();
  if (owner === null) return;
  const key = accountScope.scopedKey(HELD_KEY);
  const parked = loadHeld(key);
  if (!parked.length) return;
  const list = unparkInto(loadList(), parked);
  saveList(list);
  // The take lists and page plans come back to the bare keys the reader reads, folded
  // with whatever the device holds under them now (takes made signed out and claimed
  // as this account's) — see library/scanHold.
  const store = liveHoldStore();
  if (store) restoreScanState(store, owner, parked.map((d) => d.id));
  try {
    localStorage.removeItem(key);
  } catch {
    /* the rows are listed; a stale held copy is deduplicated on the next unpark */
  }
  useImports.setState({ list });
  try {
    window.dispatchEvent(new Event("tentacle:shelf-piece"));
  } catch {
    /* no window (tests) */
  }
}

accountScope.register({
  // Device-global: the same list whoever is signed in — except for the rows a sign-out
  // set aside for the account that is now signing back in (HELD_KEY). Those return to
  // the list, so the scans the account never uploaded are its tiles again, and the
  // restore's sweep (library/shelf/scanSync) finally sends them.
  //
  // WHEN they return is the whole point. The manager reloads every store and THEN asks
  // whether the anonymous pile is this account's — a count that includes what this
  // store lists (`anonClaim` below). Unparked here, on a sign-in over the anonymous
  // device, the account's own scans were offered to it as somebody else's, and "no"
  // ran the purge over them: the held copy already spent, nothing spared them. So on
  // that path the rows wait for the answer — `absorbAnon` when the pile is kept (or
  // there was nothing to ask), `discardAnon` when it is not — and the held copy stays
  // until then, which also keeps them safe across a relaunch with the question still
  // up. A switch straight from another account asks no question, so they return now.
  reload: () => {
    const prev = reloadedFor;
    const owner = accountScope.owner();
    reloadedFor = owner;
    if (owner === null || prev === null) return;
    unpark();
  },
  absorbAnon: () => unpark(), // the anonymous rows are already listed; only the parked ones move
  anonClaim: () => {
    const scans = loadList().length;
    return scans ? { scans } : null;
  },
  discardAnon: () => {
    // The list goes NOW, not when the dynamic import resolves: answering the claim wakes
    // the shelf sync in the same tick (library/shelf/shelfSync), and it must not find
    // these scans still sitting here to file into the account that just disowned them.
    saveList([]);
    useImports.setState({ list: [] });
    // The account's own parked rows are not part of the pile: still held, so the purge
    // spares their bytes, and listed again once it has run — for the account that was
    // asked, if it is still the one signed in.
    const owner = accountScope.owner();
    void import("../library/purgeLibrary.ts")
      .then((m) => m.purgeLocalLibrary())
      .catch(() => undefined)
      .then(() => {
        if (accountScope.owner() === owner) unpark();
      });
  },
  // The held take lists and plans are a key FAMILY under the account's name (one pair
  // per parked scan), so the manager's own moves and purges, which go by exact base
  // key, do not reach them; each hook does the equivalent over the family. Both run
  // after the manager has handled HELD_KEY itself, so "what is still parked" is read
  // from the rows as they stand.
  clearAccount: (username) => {
    // The rows went with the account's other buckets, or stayed under the library
    // hold: a held list or plan with no row left to list its scan is an orphan nothing
    // can read, and goes now rather than waiting for the next purge to sweep it.
    const store = liveHoldStore();
    if (store) dropHeldStateExcept(store, username, parkedIdsOf(username));
  },
  rename: (from, to) => {
    const store = liveHoldStore();
    if (store) moveHeldState(store, from, to);
  },
});
