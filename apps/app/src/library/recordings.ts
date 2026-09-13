/**
 * Performance recordings, per document — the "record or import a take against this
 * score" library, the way ForScore and Newzik hang audio off a piece of sheet music.
 *
 * SHAPE MIRRORS bookmarks.ts. Keyed by `scoreId`, the import's CONTENT HASH (see
 * state/useImports.ts) — the same key bookmarks and annotations use, so re-importing
 * the same PDF inherits its takes, and two scans of the same piece keep their own.
 *
 * TWO TIERS. The take LIST (id, title, date, duration, the page you were on) is small
 * and lives in localStorage under `tentacle.recordings.<scoreId>` — synchronous, and
 * already on disk when the app is backgrounded out of the reader. The AUDIO BYTES are
 * large and binary, so they live in IndexedDB (recordingAudio.ts) keyed by each take's
 * own id. The list is the source of truth for what exists: a blob with no list entry is
 * an orphan, and a list entry whose blob failed to save is shown but won't play.
 *
 * Storage is injectable (`RecordingStorage`) so the parse/persist logic is testable with
 * no DOM — the same seam bookmarks.ts and markDoc use, since this project has no jsdom.
 */
import { create } from "zustand";
import {
  deleteRecordingAudio,
  loadRecordingAudio,
  saveRecordingAudio,
} from "./recordingAudio.ts";

export interface Recording {
  /** Unique per take — also the IndexedDB blob key. */
  id: string;
  /** Editable label; defaults to "Take N" (recorded) or the file name (imported). */
  title: string;
  /** ms epoch when captured / imported. */
  createdAt: number;
  /** Length in seconds (measured at capture, or read from the imported file; 0 if unknown). */
  durationS: number;
  /** Recorder / file mime, so playback and export pick the right decoder / extension. */
  mime: string;
  /** The reader page open when the take started — a ForScore touch: a recording remembers
   *  where you were, and the panel offers to jump back there. 0 when unknown (an import). */
  page: number;
  /** true = an imported audio file, false = recorded in-app. Shown as a small tag. */
  imported: boolean;
}

/** The slice of `Storage` this needs — injectable so the logic is testable without a DOM. */
export interface RecordingStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** localStorage where it exists, an inert stub where it does not (SSR, a node test run). */
const defaultStorage: RecordingStorage = {
  getItem: (key) => {
    try {
      return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
    } catch {
      /* full or unavailable — the audio itself is in IndexedDB; only the label list is lost */
    }
  },
};

export const recordingsKey = (scoreId: string): string => `tentacle.recordings.${scoreId}`;

/**
 * Coerce one stored entry into a `Recording`, or null if it is unusable.
 *
 * Requires only a non-empty `id` (the blob key — without it the take can never play) and
 * defaults every other field, so a list half-written during a crash, or from a slightly
 * older build, still loads instead of taking the whole score's history down with it.
 */
const normalize = (v: unknown): Recording | null => {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id === "") return null;
  return {
    id: r.id,
    title: typeof r.title === "string" && r.title !== "" ? r.title : "Recording",
    createdAt: typeof r.createdAt === "number" && isFinite(r.createdAt) ? r.createdAt : 0,
    durationS:
      typeof r.durationS === "number" && isFinite(r.durationS) && r.durationS >= 0
        ? r.durationS
        : 0,
    mime: typeof r.mime === "string" ? r.mime : "",
    page: typeof r.page === "number" && Number.isInteger(r.page) && r.page > 0 ? r.page : 0,
    imported: r.imported === true,
  };
};

/** Parse a stored value into a take list, newest first. Filters rather than trusts. */
export const parseRecordings = (raw: string | null): Recording[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalize)
      .filter((r): r is Recording => r !== null)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
};

export const serializeRecordings = (list: Recording[]): string => JSON.stringify(list);

/** A collision-resistant take id: `crypto.randomUUID` where available, else time+random. */
const newId = (): string => {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through to the manual id */
  }
  return `rec-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
};

interface RecordingsState {
  /** The open document, or null before one is opened. */
  scoreId: string | null;
  /** Takes for the open document, newest first. */
  list: Recording[];
  /** Point the store at a document and load its takes. Idempotent for the same id. */
  open: (scoreId: string, storage?: RecordingStorage) => void;
  /** Persist a captured / imported take: write the bytes to IndexedDB, then prepend the
   *  metadata. Resolves to the stored `Recording` (null if no document is open). */
  add: (
    blob: Blob,
    meta: Omit<Recording, "id" | "createdAt">,
    storage?: RecordingStorage,
  ) => Promise<Recording | null>;
  /** Retitle a take. Empty / whitespace names are ignored (keeps the old title). */
  rename: (id: string, title: string, storage?: RecordingStorage) => void;
  /** Delete a take: drop the metadata AND its audio blob. */
  remove: (id: string, storage?: RecordingStorage) => Promise<void>;
  /**
   * Forget every take's remembered PAGE, keeping the takes themselves.
   *
   * A page number is only meaningful against the pagination it was captured on. A PDF's is part of
   * the file and never moves, but an engraved score re-flows — a note-size preset, a page-turn
   * edit, a switch between the readers — and a stale number would send the player to different
   * music while still claiming `p.5`. Dropping it to 0 makes the panel show no jump chip, which is
   * the honest answer: the take is intact, we just no longer know where it was played.
   */
  clearPages: (storage?: RecordingStorage) => void;
}

/**
 * The identity of an engraved score's pagination — what a take's remembered page is
 * measured against, and what has to CHANGE before `clearPages` is the right call.
 *
 * The note-size preset, which reader is showing the piece, and the page-turn edits are
 * the inputs the pagination is a function of; the page COUNT is its output, and it is
 * deliberately not in here. The count is reported more than once while a single open
 * settles — the engraver draws a window of measures first and the rest after, and a
 * reflow reports again — so a key that carried it changed inside every open of a
 * multi-page piece, and the effect built to forget pages only when the layout moved
 * forgot them on every open instead. Same inputs, same pagination, same pages.
 */
export const layoutKey = (size: string, perPage: boolean, turns: string): string =>
  `${size}:${perPage ? "pp" : "one"}:${turns}`;

export const useRecordings = create<RecordingsState>((set, get) => ({
  scoreId: null,
  list: [],
  open: (scoreId, storage = defaultStorage) => {
    if (get().scoreId === scoreId) return;
    set({ scoreId, list: parseRecordings(storage.getItem(recordingsKey(scoreId))) });
  },
  add: async (blob, meta, storage = defaultStorage) => {
    const { scoreId } = get();
    if (!scoreId) return null;
    const rec: Recording = {
      id: newId(),
      title: meta.title,
      createdAt: Date.now(),
      durationS: Math.max(0, Math.round(meta.durationS)),
      mime: meta.mime,
      page: meta.page,
      imported: meta.imported,
    };
    // Bytes first: a metadata row whose blob never landed is a take that can't play, which
    // is worse than dropping it — but the save is best-effort and never throws, so on a full
    // disk we still record the row (shown, un-playable) rather than losing the user's tap.
    await saveRecordingAudio(rec.id, blob);
    // Re-read: an await elapsed, and the reader could have opened a different score meanwhile.
    if (get().scoreId !== scoreId) return rec;
    const next = [rec, ...get().list];
    storage.setItem(recordingsKey(scoreId), serializeRecordings(next));
    set({ list: next });
    return rec;
  },
  clearPages: (storage = defaultStorage) => {
    const { scoreId, list } = get();
    if (!scoreId || !list.some((r) => r.page > 0)) return; // nothing to forget — no write, no render
    const next = list.map((r) => (r.page > 0 ? { ...r, page: 0 } : r));
    storage.setItem(recordingsKey(scoreId), serializeRecordings(next));
    set({ list: next });
  },
  rename: (id, title, storage = defaultStorage) => {
    const { scoreId, list } = get();
    if (!scoreId) return;
    const clean = title.trim();
    if (!clean) return;
    const next = list.map((r) => (r.id === id ? { ...r, title: clean } : r));
    storage.setItem(recordingsKey(scoreId), serializeRecordings(next));
    set({ list: next });
  },
  remove: async (id, storage = defaultStorage) => {
    const { scoreId, list } = get();
    if (!scoreId) return;
    const next = list.filter((r) => r.id !== id);
    storage.setItem(recordingsKey(scoreId), serializeRecordings(next));
    set({ list: next });
    await deleteRecordingAudio(id);
  },
}));

/** Load a take's audio and hand back a playable object URL, or null. The caller owns
 *  revoking it (see RecordingsPanel) — kept here so the IndexedDB read lives with its store. */
export async function recordingUrl(id: string): Promise<string | null> {
  const blob = await loadRecordingAudio(id);
  return blob ? URL.createObjectURL(blob) : null;
}
