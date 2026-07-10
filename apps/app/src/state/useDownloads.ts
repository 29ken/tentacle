import { create } from "zustand";
import { api, type LibraryScore } from "../api/client.ts";

/**
 * Downloaded-for-offline pieces. "Download" pins a piece's MusicXML (and note timeline)
 * into a dedicated Cache-Storage bucket that — unlike the LRU view caches (omr/xmlStore,
 * state/scoreCache) — is never evicted, plus a persisted metadata list so the Library
 * can list them while offline. Read the pinned MusicXML with `offlineXml`.
 */
const CACHE = "tentacle-downloads-v1";
const LIST_KEY = "tentacle.downloads";

export interface DownloadedPiece {
  source: string;
  ext_id: string;
  uid: string;
  title: string;
  composer?: string | null;
  instrument?: string | null;
  musicxml_url: string;
}

function loadList(): DownloadedPiece[] {
  try {
    return JSON.parse(localStorage.getItem(LIST_KEY) || "[]") as DownloadedPiece[];
  } catch {
    return [];
  }
}
function saveList(list: DownloadedPiece[]): void {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
  } catch {
    /* storage full / unavailable — the pinned files still cover offline reads */
  }
}
async function bucket(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE);
  } catch {
    return null;
  }
}
function key(source: string, ext: string, kind: "xml" | "notes"): string {
  return `https://downloads.tentacle/${encodeURIComponent(source)}/${encodeURIComponent(ext)}/${kind}`;
}

interface DownloadsState {
  list: DownloadedPiece[];
  busy: string | null; // uid currently downloading
  isDownloaded: (uid: string) => boolean;
  download: (score: LibraryScore) => Promise<boolean>;
  remove: (uid: string) => Promise<void>;
  /** Pinned MusicXML for an offline read, or null if not downloaded / unavailable. */
  offlineXml: (source: string, ext: string) => Promise<string | null>;
}

export const useDownloads = create<DownloadsState>((set, get) => ({
  list: loadList(),
  busy: null,
  isDownloaded: (uid) => get().list.some((d) => d.uid === uid),

  download: async (score) => {
    if (get().isDownloaded(score.uid)) return true;
    set({ busy: score.uid });
    try {
      const store = await bucket();
      const res = await fetch(api.libraryMusicXmlUrl(score));
      if (!res.ok) throw new Error(String(res.status));
      const xml = await res.text();
      if (store) {
        await store.put(
          key(score.source, score.ext_id, "xml"),
          new Response(xml, { headers: { "Content-Type": "application/xml" } }),
        );
        // The note timeline (for offline play-along/grading) — best-effort.
        try {
          const notes = await api.getTimeline({ source: score.source, id: score.ext_id });
          await store.put(key(score.source, score.ext_id, "notes"), new Response(JSON.stringify(notes)));
        } catch {
          /* timeline optional — viewing still works offline */
        }
      }
      const meta: DownloadedPiece = {
        source: score.source,
        ext_id: score.ext_id,
        uid: score.uid,
        title: score.title,
        composer: score.composer,
        instrument: score.instrument,
        musicxml_url: score.musicxml_url,
      };
      const list = [meta, ...get().list.filter((d) => d.uid !== score.uid)];
      saveList(list);
      set({ list, busy: null });
      return true;
    } catch {
      set({ busy: null });
      return false;
    }
  },

  remove: async (uid) => {
    const d = get().list.find((x) => x.uid === uid);
    if (d) {
      const store = await bucket();
      if (store) {
        await store.delete(key(d.source, d.ext_id, "xml"));
        await store.delete(key(d.source, d.ext_id, "notes"));
      }
    }
    const list = get().list.filter((x) => x.uid !== uid);
    saveList(list);
    set({ list });
  },

  offlineXml: async (source, ext) => {
    const store = await bucket();
    if (!store) return null;
    const r = await store.match(key(source, ext, "xml"));
    return r ? r.text() : null;
  },
}));
