import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";

/**
 * Durable cache for RENDERED sheet music (OSMD's SVG markup), so a score the player has
 * already opened paints instantly even after iOS has killed the app — the in-memory
 * cache dies with the process, and re-rendering is the expensive part (a full parse +
 * layout, seconds on a big score).
 *
 * Storage: the real filesystem on device (Directory.Cache — the OS may reclaim it under
 * pressure, which is exactly right for a cache; WKWebView's Cache Storage is unreliable,
 * see state/useDownloads), Cache Storage on the web.
 *
 * The markup is gzipped before it's stored: a rendered score is megabytes of extremely
 * repetitive XML, and gzip takes it down roughly 10x. Without that, 20 pieces x 3 note
 * sizes would run to hundreds of MB on disk.
 *
 * IMPORTANT: a render is only valid for the exact viewport + note size + page direction
 * it was laid out for (the page format and zoom are derived from the host's pixel size),
 * so the caller must fold all of those into the key — see FullscreenScore.renderCacheKey.
 */
const FOLDER = "tentacle-renders";
const WEB_CACHE = "tentacle-renders-v1";
const INDEX_KEY = "tentacle.rendercache.v1";
/** Total on-disk budget for cached renders (compressed bytes). LRU-evicted past this. */
const BUDGET_BYTES = 60 * 1024 * 1024;

const native = Capacitor.isNativePlatform();

interface IndexEntry {
  k: string; // cache key
  b: number; // stored size in bytes
  t: number; // last used (epoch ms)
}

function loadIndex(): IndexEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(INDEX_KEY) || "[]") as IndexEntry[];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}
function saveIndex(index: IndexEntry[]): void {
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(index));
  } catch {
    /* storage full — the files are still readable, we just lose LRU bookkeeping */
  }
}

/** Filesystem-safe deterministic filename for a key (djb2). */
function fileFor(key: string): string {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 33) + key.charCodeAt(i)) >>> 0;
  return `${FOLDER}/${h.toString(36)}.svgz`;
}

// --- gzip helpers. CompressionStream is present in modern WebKit; if it isn't we store
// the raw bytes and detect that on read via the gzip magic number, so old runtimes still
// work (just bigger).
const GZIP_MAGIC = [0x1f, 0x8b];

async function deflate(text: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  if (typeof CompressionStream === "undefined") return bytes;
  try {
    const blob = new Blob([bytes as unknown as BlobPart]);
    const stream = blob.stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return bytes;
  }
}

async function inflate(bytes: Uint8Array): Promise<string> {
  const gzipped = bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1];
  if (!gzipped || typeof DecompressionStream === "undefined") {
    return new TextDecoder().decode(bytes);
  }
  const blob = new Blob([bytes as unknown as BlobPart]);
  return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

// Capacitor's Filesystem moves binary as base64.
function toBase64(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000; // chunked: String.fromCharCode(...bigArray) blows the call stack
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}
function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function webCache(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(WEB_CACHE);
  } catch {
    return null;
  }
}

/** The cached SVG for `key`, or null. Touches its LRU timestamp on a hit. */
export async function readRender(key: string): Promise<string | null> {
  try {
    let svg: string | null = null;
    if (native) {
      const res = await Filesystem.readFile({ path: fileFor(key), directory: Directory.Cache });
      svg = typeof res.data === "string" ? await inflate(fromBase64(res.data)) : null;
    } else {
      const store = await webCache();
      const hit = await store?.match(`https://renders.tentacle/${encodeURIComponent(key)}`);
      svg = hit ? await hit.text() : null;
    }
    if (svg) {
      const index = loadIndex();
      const entry = index.find((e) => e.k === key);
      if (entry) {
        entry.t = Date.now();
        saveIndex(index);
      }
    }
    return svg;
  } catch {
    return null; // not cached / unreadable
  }
}

/** Store a rendered SVG, evicting least-recently-used entries to stay under budget. */
export async function writeRender(key: string, svg: string): Promise<void> {
  try {
    let bytes: number;
    if (native) {
      const packed = toBase64(await deflate(svg));
      bytes = packed.length;
      await Filesystem.writeFile({
        path: fileFor(key),
        data: packed,
        directory: Directory.Cache,
        recursive: true,
      });
    } else {
      const store = await webCache();
      if (!store) return;
      bytes = svg.length;
      await store.put(`https://renders.tentacle/${encodeURIComponent(key)}`, new Response(svg));
    }

    const index = loadIndex().filter((e) => e.k !== key);
    index.push({ k: key, b: bytes, t: Date.now() });
    index.sort((a, b) => a.t - b.t); // oldest first
    let total = index.reduce((sum, e) => sum + e.b, 0);
    while (total > BUDGET_BYTES && index.length > 1) {
      const victim = index.shift()!;
      total -= victim.b;
      await removeRender(victim.k);
    }
    saveIndex(index);
  } catch {
    /* out of space / no filesystem — the in-memory cache still works this session */
  }
}

async function removeRender(key: string): Promise<void> {
  try {
    if (native) {
      await Filesystem.deleteFile({ path: fileFor(key), directory: Directory.Cache });
    } else {
      const store = await webCache();
      await store?.delete(`https://renders.tentacle/${encodeURIComponent(key)}`);
    }
  } catch {
    /* already gone */
  }
}
