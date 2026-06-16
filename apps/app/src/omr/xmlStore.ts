/**
 * Durable MusicXML cache, backed by the Cache Storage API.
 *
 * ScoreView keeps an in-memory map so re-opening a score within a session skips
 * the re-download; this adds a second tier that survives app restarts, so a score
 * the player has already viewed renders straight from disk and never hits the
 * server again. Both tiers degrade gracefully — if Cache Storage is unavailable
 * (older webview, insecure context) every call is a quiet no-op and the in-memory
 * cache still applies.
 */
const CACHE_NAME = "tentacle-musicxml-v1";
/** Cap stored scores — each is a multi-KB→MB string; trims oldest first (FIFO). */
const MAX_ENTRIES = 60;

function cacheStore(): Promise<Cache> | null {
  try {
    if (typeof caches === "undefined") return null;
    return caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** Cache Storage keys must be URLs; namespace raw keys onto a synthetic origin. */
function asRequestKey(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://musicxml.cache/${encodeURIComponent(url)}`;
}

export async function readPersistedXml(url: string): Promise<string | null> {
  const store = cacheStore();
  if (!store) return null;
  try {
    const res = await (await store).match(asRequestKey(url));
    return res ? await res.text() : null;
  } catch {
    return null;
  }
}

export async function writePersistedXml(url: string, xml: string): Promise<void> {
  const store = cacheStore();
  if (!store) return;
  try {
    const cache = await store;
    await cache.put(
      asRequestKey(url),
      new Response(xml, { headers: { "Content-Type": "application/xml" } }),
    );
    // keys() preserves insertion order, so the front is the oldest.
    const keys = await cache.keys();
    if (keys.length > MAX_ENTRIES) {
      await Promise.all(keys.slice(0, keys.length - MAX_ENTRIES).map((k) => cache.delete(k)));
    }
  } catch {
    /* quota exceeded / unsupported — the in-memory cache still covers this session */
  }
}
