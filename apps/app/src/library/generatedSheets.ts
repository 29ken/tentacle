import { create } from "zustand";
import type { LibraryScore } from "../api/client.ts";
import { accountScope, scopedKey } from "../state/accountScope.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { FUNDAMENTALS_FOLDER_ID, useLibraryFolders } from "../state/useLibraryFolders.ts";
import { useInstrument, instrumentSpec } from "../state/useInstrument.ts";
import { playableStartOctaves, instrumentById, rootByName } from "../scales/scales.ts";
import { sheetId, sheetXml, type FundamentalsSheet, type SheetExercise } from "../scales/sheet.ts";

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
 *
 * LOCAL TO THE DEVICE, BUT NOT TO THE PLAYER. Because the spec rebuilds the notation
 * exactly, a generated sheet is the one kind of piece that can follow an account in full:
 * the shelf sync (library/shelf/) carries the specs themselves, and the other device
 * re-pins the XML from them. That is why this store stamps its writes and keeps graves
 * for deletions — see useLibraryFolders for the reasoning — and why its keys are
 * account-scoped now that they leave the device.
 */
const LIST_KEY = "tentacle.generatedSheets";
/** Set once the sample sheet has been planted, so deleting it is permanent. */
const SEEDED_KEY = "tentacle.generatedSheets.seeded";
/** Sheet id -> when it was deleted. Its own key rather than a field on the list, so the
 *  list stays the plain array every older build already wrote and reads. */
const GRAVES_KEY = "tentacle.generatedSheets.graves";

export interface SavedSheet {
  /** Content id of the spec (see `scales/sheet.sheetId`) — regenerating the same
   *  sheet lands on the same document instead of a near-identical duplicate. */
  id: string;
  sheet: FundamentalsSheet;
  addedAt: number;
  /** When the spec was last re-saved under this id — a rename keeps `addedAt` (the
   *  document is the same document) but has to move the sync's stamp, or the other
   *  device's older copy of the same sheet would win the merge. */
  updatedAt?: number;
}

/** The library document key for a saved sheet — what folder membership hangs off.
 *  Must match the key `mergeLibraryDocs` builds (see library/libraryDocs.ts). */
export const sheetDocKey = (id: string): string => `sheet:${id}`;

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
    const raw = JSON.parse(localStorage.getItem(scopedKey(LIST_KEY)) || "[]") as unknown[];
    // Filter rather than trust: a truncated or hand-edited entry with no exercise would
    // render an empty document in the reader with no way to tell why. Sheets briefly
    // held an `exercises` ARRAY (a page could stack a scale, its arpeggio and broken
    // thirds); that was dropped, so anything stored then keeps its first exercise
    // rather than vanishing from someone's library.
    return raw.flatMap((row) => {
      const r = row as SavedSheet & { sheet?: { exercises?: SheetExercise[] } };
      if (!r || typeof r.id !== "string" || !r.sheet) return [];
      const exercise = r.sheet.exercise ?? r.sheet.exercises?.[0];
      if (!exercise) return [];
      return [{ ...r, sheet: { ...r.sheet, exercise } }];
    });
  } catch {
    return [];
  }
}

function saveList(list: SavedSheet[]): void {
  try {
    localStorage.setItem(scopedKey(LIST_KEY), JSON.stringify(list));
  } catch {
    /* storage full — the sheets already pinned still open */
  }
}

function loadGraves(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(scopedKey(GRAVES_KEY)) || "{}") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveGraves(graves: Record<string, number>): void {
  try {
    localStorage.setItem(scopedKey(GRAVES_KEY), JSON.stringify(graves));
  } catch {
    /* storage full — a deleted sheet may come back on the next sync; the sheets open */
  }
}

interface GeneratedSheetsState {
  list: SavedSheet[];
  /** Sheet id -> when it was deleted, so the account merge can't hand it back. */
  graves: Record<string, number>;
  /** Save a sheet (or return the existing one with the same content) and pin its XML.
   *  Resolves null only if the XML could not be pinned — the caller must not then
   *  claim it saved, because the reader would open on nothing. */
  add: (sheet: FundamentalsSheet) => Promise<SavedSheet | null>;
  remove: (id: string) => void;
  /** Re-pin a sheet's XML if the pin is gone (storage cleared, new device restore). */
  ensurePinned: (id: string) => Promise<void>;
  /** Plant the one sample sheet, once ever. See `seedSample` below. */
  seedSample: () => Promise<void>;
  /**
   * Replace the list with the account's merged copy (library/shelf), and re-pin anything
   * whose XML this device has never built. The pin is what makes a synced sheet a real
   * document here rather than a tile that opens on nothing — see `ensurePinned`.
   */
  hydrate: (list: SavedSheet[], graves: Record<string, number>) => void;
}

export const useGeneratedSheets = create<GeneratedSheetsState>((set, get) => ({
  list: loadList(),
  graves: loadGraves(),

  add: async (sheet) => {
    const id = sheetId(sheet);
    const url = sheetUrl(id);
    const ok = await useDownloads.getState().pinXmlAt(url, sheetXml(sheet));
    if (!ok) return null;
    const existing = get().list.find((s) => s.id === id);
    // Same music, possibly a new name: keep the original document (its annotations
    // hang off the id) and let the rename ride on the title the player typed.
    const now = Date.now();
    const saved: SavedSheet = existing
      ? { ...existing, sheet, updatedAt: now }
      : { id, sheet, addedAt: now };
    const list = [saved, ...get().list.filter((s) => s.id !== id)];
    // Saving a sheet again after deleting it is a deliberate act — clear the grave, or
    // the account's record of the deletion would remove it again on the next sync.
    const graves = { ...get().graves };
    delete graves[id];
    set({ list, graves });
    saveList(list);
    saveGraves(graves);
    // A NEW sheet is filed in Fundamentals — that folder is the whole reason a
    // generated sheet does not need a slot in the root grid. Only on creation: a
    // re-save (a rename) must not drag a sheet back out of wherever it was moved to.
    if (!existing) {
      useLibraryFolders.getState().assign(sheetDocKey(id), FUNDAMENTALS_FOLDER_ID);
    }
    return saved;
  },

  remove: (id) => {
    const list = get().list.filter((s) => s.id !== id);
    const graves = { ...get().graves, [id]: Date.now() };
    set({ list, graves });
    saveList(list);
    saveGraves(graves);
  },

  hydrate: (list, graves) => {
    set({ list, graves });
    saveList(list);
    saveGraves(graves);
    // Sheets that arrived from the account have no pinned XML on this device yet. Rebuild
    // it from each spec — that is the whole reason the spec is what travels.
    void Promise.all(list.map((s) => get().ensurePinned(s.id)));
  },

  /**
   * Plant a single sample — a one-octave A minor scale — in the Fundamentals folder,
   * so the folder is not an empty room on a new install and there is something to
   * open, read and play before generating anything.
   *
   * ONCE EVER. The sample is an ordinary document: deleting it is meant to stick, so
   * the flag is what makes "already seeded" different from "you threw it away". The
   * flag is set only on success, so a device that could not store it tries again next
   * launch rather than silently never having one.
   */
  seedSample: async () => {
    try {
      if (sampleSeeded()) return;
    } catch {
      return; // no storage → no way to remember, so never plant a sample that respawns
    }
    const instrumentId = useInstrument.getState().id;
    const root = rootByName("A");
    // Pitched where this instrument can actually play it — a cellist gets cello-register
    // A minor, not a violin's.
    const startOctave =
      playableStartOctaves(root, 1, instrumentById(instrumentId))[0] ??
      Math.floor((instrumentSpec(instrumentId).strings[0]?.midi ?? 57) / 12) - 1;
    const saved = await get().add({
      title: "A minor scale",
      bpm: 72,
      instrumentId,
      exercise: {
        family: "scales",
        rootName: "A",
        typeId: "aeolian",
        octaves: 1,
        startOctave,
        direction: "up",
      },
    });
    if (!saved) return;
    markSampleSeeded();
  },

  ensurePinned: async (id) => {
    const saved = get().list.find((s) => s.id === id);
    if (!saved) return;
    const url = sheetUrl(id);
    if ((await useDownloads.getState().pinnedXml(url)) != null) return;
    await useDownloads.getState().pinXmlAt(url, sheetXml(saved.sheet));
  },
}));

/** Whether the sample sheet has been planted for the account currently signed in. Read
 *  and written through here so the shelf sync can carry the flag without reaching for a
 *  storage key of its own (see library/shelf/shelfLocal.ts). */
/** Mirrors the stored flag for this session. Storage can be full, disabled, or simply
 *  absent (tests), and a flag that only ever lived on disk would then read false forever —
 *  so the sample would be re-planted on every library open, and the shelf would keep
 *  telling the account it had never been seeded. */
let seededHere = false;

export function sampleSeeded(): boolean {
  if (seededHere) return true;
  try {
    return !!localStorage.getItem(scopedKey(SEEDED_KEY));
  } catch {
    return false;
  }
}

export function markSampleSeeded(): void {
  seededHere = true;
  try {
    localStorage.setItem(scopedKey(SEEDED_KEY), "1");
  } catch {
    /* best-effort; it holds for this session either way */
  }
}

/** Follow the signed-in account. Sheets generated before signing in belong to whoever
 *  then signs in, so they are folded in (account-first on a shared id). */
accountScope.register({
  reload: () => {
    useGeneratedSheets.setState({ list: loadList(), graves: loadGraves() });
    // The session mirror belongs to the account that set it — a different player signing
    // in on this device has their own answer, which is on disk under their own key.
    seededHere = false;
  },
  absorbAnon: (readAnon) => {
    let anon: unknown[];
    try {
      anon = JSON.parse(readAnon(LIST_KEY) || "[]") as unknown[];
    } catch {
      return;
    }
    const cur = useGeneratedSheets.getState();
    const byId = new Map(cur.list.map((s) => [s.id, s] as const));
    for (const row of anon) {
      const r = row as SavedSheet;
      if (!r || typeof r.id !== "string" || !r.sheet || byId.has(r.id)) continue;
      byId.set(r.id, { id: r.id, sheet: r.sheet, addedAt: r.addedAt ?? 0, updatedAt: r.updatedAt });
    }
    useGeneratedSheets.getState().hydrate([...byId.values()], cur.graves);
  },
});
