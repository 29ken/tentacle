import { create } from "zustand";
import type { LibraryScore } from "../api/client.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { sheetId, sheetXml, type FundamentalsSheet } from "../scales/sheet.ts";

/**
 * Fundamentals sheets the player generated, as ordinary library documents.
 *
 * A generated sheet has no server piece behind it — nothing to fetch, nothing to
 * download. What it does have is a deterministic spec, so the strategy here is to
 * store the SPEC (a couple of hundred bytes) and regenerate the MusicXML on demand
 * rather than persist a document that can always be rebuilt.
 *
 * THE URL TRICK. Every notation reader in the app loads by URL (`loadMusicXml`),
 * and it consults the offline pin before the network. So a sheet is pinned under a
 * URL on the `.invalid` TLD — reserved by RFC 2606 and guaranteed never to resolve —
 * which means the reader finds it locally, always, and a bug that somehow reached
 * the network would fail fast and loudly instead of silently hitting a real host.
 * `ensurePinned` rebuilds the pin if storage was cleared, so the pin is a cache and
 * the list is the truth.
 *
 * Deliberately NOT in `useDownloads`' list: those are pieces pinned FROM the server
 * and un-pinning them is meaningful. A generated sheet is only ever local.
 */
const LIST_KEY = "tentacle.generatedSheets";

export interface SavedSheet {
  /** Content id of the spec (see `scales/sheet.sheetId`) — regenerating the same
   *  sheet lands on the same document instead of a near-identical duplicate. */
  id: string;
  sheet: FundamentalsSheet;
  addedAt: number;
}

/** Where a generated sheet's MusicXML lives, as far as every reader is concerned. */
export function sheetUrl(id: string): string {
  return `https://generated.invalid/${id}.musicxml`;
}

/** A saved sheet as the `LibraryScore` the detail view and reader already understand. */
export function sheetToScore(saved: SavedSheet): LibraryScore {
  return {
    uid: `generated:${saved.id}`,
    source: "generated",
    ext_id: saved.id,
    title: saved.sheet.title,
    composer: null,
    instrument: saved.sheet.instrumentId,
    musicxml_url: sheetUrl(saved.id),
    kind: "musicxml",
    tempo_bpm: saved.sheet.bpm,
  };
}

function loadList(): SavedSheet[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LIST_KEY) || "[]") as SavedSheet[];
    // Filter rather than trust: a truncated or hand-edited entry with no exercises
    // would render an empty document in the reader with no way to tell why.
    return raw.filter((s) => s && typeof s.id === "string" && Array.isArray(s.sheet?.exercises));
  } catch {
    return [];
  }
}

function saveList(list: SavedSheet[]): void {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
  } catch {
    /* storage full — the sheets already pinned still open */
  }
}

interface GeneratedSheetsState {
  list: SavedSheet[];
  /** Save a sheet (or return the existing one with the same content) and pin its XML.
   *  Resolves null only if the XML could not be pinned — the caller must not then
   *  claim it saved, because the reader would open on nothing. */
  add: (sheet: FundamentalsSheet) => Promise<SavedSheet | null>;
  remove: (id: string) => void;
  /** Re-pin a sheet's XML if the pin is gone (storage cleared, new device restore). */
  ensurePinned: (id: string) => Promise<void>;
}

export const useGeneratedSheets = create<GeneratedSheetsState>((set, get) => ({
  list: loadList(),

  add: async (sheet) => {
    const id = sheetId(sheet);
    const url = sheetUrl(id);
    const ok = await useDownloads.getState().pinXmlAt(url, sheetXml(sheet));
    if (!ok) return null;
    const existing = get().list.find((s) => s.id === id);
    // Same music, possibly a new name: keep the original document (its annotations
    // hang off the id) and let the rename ride on the title the player typed.
    const saved: SavedSheet = existing
      ? { ...existing, sheet }
      : { id, sheet, addedAt: Date.now() };
    const list = [saved, ...get().list.filter((s) => s.id !== id)];
    set({ list });
    saveList(list);
    return saved;
  },

  remove: (id) => {
    const list = get().list.filter((s) => s.id !== id);
    set({ list });
    saveList(list);
  },

  ensurePinned: async (id) => {
    const saved = get().list.find((s) => s.id === id);
    if (!saved) return;
    const url = sheetUrl(id);
    if ((await useDownloads.getState().pinnedXml(url)) != null) return;
    await useDownloads.getState().pinXmlAt(url, sheetXml(saved.sheet));
  },
}));
