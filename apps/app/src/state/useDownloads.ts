import { create } from "zustand";
import { api, type LibraryScore } from "../api/client.ts";

/**
 * Downloaded-for-offline pieces. "Download" pins a piece's MusicXML into a dedicated
 * Cache-Storage bucket that — unlike the LRU view caches (omr/xmlStore, cap 60) — is
 * never evicted, plus a persisted metadata list so the Library can list them offline.
 * The XML is keyed by its real request URL so the notation readers (ScoreView's
 * loadMusicXml, FullscreenScore) find it via `pinnedXml(url)` after the LRU cache has
 * evicted it. Downloading also calls api.getTimeline, which persists the note timeline
 * into its own cache (state/scoreCache) for offline play-along.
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

interface DownloadsState {
  list: DownloadedPiece[];
  busy: string | null; // uid currently downloading
  isDownloaded: (uid: string) => boolean;
  download: (score: LibraryScore) => Promise<boolean>;
  remove: (uid: string) => Promise<void>;
  /** Pinned MusicXML for an offline read (keyed by request URL), or null if not pinned. */
  pinnedXml: (url: string) => Promise<string | null>;
}

export const useDownloads = create<DownloadsState>((set, get) => ({
  list: loadList(),
  busy: null,
  isDownloaded: (uid) => get().list.some((d) => d.uid === uid),

  download: async (score) => {
    if (get().busy === score.uid) return false; // already in flight — no double-fetch
    if (get().isDownloaded(score.uid)) return true;
    set({ busy: score.uid });
    try {
      const store = await bucket();
      if (!store) {
        set({ busy: null });
        return false; // no Cache Storage → can't pin anything; don't claim success
      }
      const url = api.libraryMusicXmlUrl(score);
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      const xml = await res.text();
      // Key by the real URL so loadMusicXml/FullscreenScore find it after LRU eviction.
      await store.put(url, new Response(xml, { headers: { "Content-Type": "application/xml" } }));
      // Warms the note timeline into its own persistent cache (offline play-along).
      try {
        await api.getTimeline({ source: score.source, id: score.ext_id });
      } catch {
        /* timeline optional — viewing still works offline */
      }
      void navigator.storage?.persist?.(); // ask WebKit not to evict under pressure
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
      if (store) await store.delete(api.libraryMusicXmlUrl(d));
    }
    const list = get().list.filter((x) => x.uid !== uid);
    saveList(list);
    set({ list });
  },

  pinnedXml: async (url) => {
    const store = await bucket();
    if (!store) return null;
    const r = await store.match(url);
    return r ? r.text() : null;
  },
}));
