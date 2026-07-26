import { create } from "zustand";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { base64FromBytes, bytesFromBase64 } from "./base64.ts";
import { dropDocPages } from "../library/pageStore.ts";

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

const fileFor = (id: string): string => `${FS_FOLDER}/${id}.pdf`;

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
  /** Rename a saved scan. The title is trimmed; an empty result is a no-op so a doc can
   *  never lose its name. No-op too if the id isn't present. Persists + notifies subscribers,
   *  so the library grid and any open reader re-derive the new name. */
  rename: (id: string, title: string) => void;
  remove: (id: string) => Promise<void>;
  /** The imported file's bytes as base64 for a reader (pdf.js), or null if missing. */
  readBase64: (id: string) => Promise<string | null>;
}

export const useImports = create<ImportsState>((set, get) => ({
  list: loadList(),
  has: (id) => get().list.some((d) => d.id === id),

  add: async (meta, base64) => {
    if (!get().has(meta.id) && !(await pinBytes(meta.id, base64))) return null;
    const row: SavedImport = { ...meta, addedAt: Date.now() };
    const list = [row, ...get().list.filter((d) => d.id !== meta.id)];
    saveList(list);
    set({ list });
    if (!native) void navigator.storage?.persist?.();
    return row;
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
  },

  remove: async (id) => {
    await deletePinned(id);
    // The reader caches this scan's rendered pages on disk (tens of MB for a big one), keyed by
    // this same content hash. Deleting the score has to take them with it, or the pixels of a
    // document nobody can open any more sit there until the cache's own budget evicts them.
    await dropDocPages(id);
    const list = get().list.filter((d) => d.id !== id);
    saveList(list);
    set({ list });
  },

  readBase64: (id) => readBytesBase64(id),
}));
