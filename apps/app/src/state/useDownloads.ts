import { create } from "zustand";
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { api, type LibraryScore } from "../api/client.ts";
import { notePiece, notePieceGone } from "../library/shelf/shelfPieces.ts";

/**
 * Downloaded-for-offline pieces. "Download" pins a piece's MusicXML so it renders with
 * no connection, plus a persisted metadata list so the Library can list them offline.
 *
 * Storage tier: on a device we write to the real filesystem (@capacitor/filesystem,
 * Directory.Data) — WKWebView's Cache Storage is unreliable/evictable, which is why
 * "Save offline" could silently fail on iOS. On the web we fall back to a dedicated
 * Cache-Storage bucket. Either way it's keyed by the MusicXML request URL so the
 * notation readers (ScoreView's loadMusicXml, FullscreenScore) find it via
 * `pinnedXml(url)`. Downloading also warms api.getTimeline for offline play-along.
 */
const CACHE = "tentacle-downloads-v1";
const LIST_KEY = "tentacle.downloads";
const FS_FOLDER = "tentacle-downloads";
const native = Capacitor.isNativePlatform();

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

/** Deterministic filesystem path for a URL (djb2), so writer and reader agree without
 *  a lookup table and the name is always filesystem-safe. */
function fileFor(url: string): string {
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = (Math.imul(h, 33) + url.charCodeAt(i)) >>> 0;
  return `${FS_FOLDER}/${h.toString(36)}.musicxml`;
}

/** Pin the MusicXML durably. Returns false if nothing could be stored (so the caller
 *  never reports a false "saved"). */
async function pinXml(url: string, xml: string): Promise<boolean> {
  if (native) {
    try {
      await Filesystem.writeFile({
        path: fileFor(url),
        data: xml,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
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
    await store.put(url, new Response(xml, { headers: { "Content-Type": "application/xml" } }));
    return true;
  } catch {
    return false;
  }
}

async function readPinnedXml(url: string): Promise<string | null> {
  if (native) {
    try {
      const r = await Filesystem.readFile({
        path: fileFor(url),
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      return typeof r.data === "string" ? r.data : null;
    } catch {
      return null; // not downloaded / unreadable
    }
  }
  const store = await bucket();
  if (!store) return null;
  const r = await store.match(url);
  return r ? r.text() : null;
}

/** Fetch text while reporting 0..1 progress from Content-Length. Falls back to a plain
 *  read when the length is missing. (Clamped: a gzipped response reports its COMPRESSED
 *  length, so decoded bytes can exceed it — the bar just saturates near the end.) */
async function readWithProgress(res: Response, onProgress: (f: number) => void): Promise<string> {
  const total = Number(res.headers.get("Content-Length")) || 0;
  const reader = total ? res.body?.getReader?.() : undefined;
  if (!reader) return res.text();
  const chunks: BlobPart[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.length;
      onProgress(Math.min(0.99, received / total));
    }
  }
  onProgress(1);
  return new Blob(chunks).text();
}

async function deletePinned(url: string): Promise<void> {
  if (native) {
    try {
      await Filesystem.deleteFile({ path: fileFor(url), directory: Directory.Data });
    } catch {
      /* already gone */
    }
    return;
  }
  const store = await bucket();
  if (store) await store.delete(url);
}

interface DownloadsState {
  list: DownloadedPiece[];
  busy: string | null; // uid currently downloading
  progress: number; // 0..1 for the busy download (drives the button's % bar)
  isDownloaded: (uid: string) => boolean;
  download: (score: LibraryScore) => Promise<boolean>;
  remove: (uid: string) => Promise<void>;
  /** Pinned MusicXML for an offline read (keyed by request URL), or null if not pinned. */
  pinnedXml: (url: string) => Promise<string | null>;
  /**
   * Pin MusicXML the app produced itself, under a URL of its own choosing — a
   * generated fundamentals sheet has no server to fetch from, but every notation
   * reader still loads by URL. False = nothing could be stored, so the caller must
   * not report a save (see library/generatedSheets.ts).
   */
  pinXmlAt: (url: string, xml: string) => Promise<boolean>;
}

export const useDownloads = create<DownloadsState>((set, get) => ({
  list: loadList(),
  busy: null,
  progress: 0,
  isDownloaded: (uid) => get().list.some((d) => d.uid === uid),

  download: async (score) => {
    if (get().busy === score.uid) return false; // already in flight — no double-fetch
    if (get().isDownloaded(score.uid)) return true;
    set({ busy: score.uid, progress: 0 });
    try {
      const url = api.libraryMusicXmlUrl(score);
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      const xml = await readWithProgress(res, (f) => set({ progress: f }));
      if (!(await pinXml(url, xml))) {
        set({ busy: null, progress: 0 });
        return false; // couldn't store it — don't claim a false "saved offline"
      }
      // Warms the note timeline into its own cache (offline play-along) — best-effort.
      try {
        await api.getTimeline({ source: score.source, id: score.ext_id });
      } catch {
        /* timeline optional — viewing still works offline */
      }
      if (!native) void navigator.storage?.persist?.(); // ask WebKit not to evict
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
      set({ list, busy: null, progress: 0 });
      // Pinning is device-local — the XML file lives here — but the DECISION to keep this
      // piece is the player's, so the account records that it is on their shelf. Without
      // this, a piece downloaded and never starred exists on one phone only. See
      // library/shelf/.
      notePiece({
        key: `piece:${score.source}:${score.ext_id}`,
        kind: "score",
        title: score.title,
        composer: score.composer,
        addedAt: Date.now(),
        score,
      });
      return true;
    } catch {
      set({ busy: null, progress: 0 });
      return false;
    }
  },

  remove: async (uid) => {
    const d = get().list.find((x) => x.uid === uid);
    if (d) await deletePinned(api.libraryMusicXmlUrl(d));
    const list = get().list.filter((x) => x.uid !== uid);
    saveList(list);
    set({ list });
    // Un-pinning is what removes a download-only piece from the library, so the account
    // has to hear about it or the other device would hand it straight back. A piece that
    // is ALSO starred keeps listing from repertoire, which this doesn't touch.
    if (d) notePieceGone(`piece:${d.source}:${d.ext_id}`);
  },

  pinnedXml: (url) => readPinnedXml(url),

  pinXmlAt: (url, xml) => pinXml(url, xml),
}));
