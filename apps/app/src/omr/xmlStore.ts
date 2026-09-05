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
/** How far into a body to look for the root element — the prolog (xml decl, DOCTYPE,
 *  a comment or two) is a few hundred bytes; this is generous without scanning a
 *  multi-MB score end to end. */
const SNIFF_BYTES = 64 * 1024;

/**
 * Does this body look like MusicXML? The durable tier is consulted BEFORE the network
 * with no TTL and no re-validation, so anything else that came back with a 200 — a
 * captive portal's splash page, a proxy's HTML error, a JSON body from a misrouted
 * path, a half-written blob — would otherwise be served from disk for that score for
 * good. Accepts an uncompressed score (either root element) or a compressed .mxl
 * (a zip, which OSMD can also load).
 */
export function looksLikeMusicXml(text: string): boolean {
  if (text.startsWith("PK\u0003\u0004")) return true;
  return /<score-(partwise|timewise)[\s/>]/.test(text.slice(0, SNIFF_BYTES));
}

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
    const cache = await store;
    const res = await cache.match(asRequestKey(url));
    if (!res) return null;
    const text = await res.text();
    // An entry written before the write-side sniff existed (or by anything else that
    // wrote here) heals itself: drop it and let the caller go to the network.
    if (!looksLikeMusicXml(text)) {
      await cache.delete(asRequestKey(url));
      return null;
    }
    return text;
  } catch {
    return null;
  }
}

/**
 * Drop the whole durable tier — the sign-out purge (library/purgeLibrary.ts).
 *
 * The bucket is keyed by URL, not by account, and `readPersistedXml` is consulted BEFORE
 * the network with no auth and no revalidation. So up to MAX_ENTRIES whole scores the
 * signed-out student read — class parts included — stayed readable on the device, and
 * survived "delete my account" as well.
 */
export async function clearPersistedXml(): Promise<void> {
  try {
    if (typeof caches !== "undefined") await caches.delete(CACHE_NAME);
  } catch {
    /* no Cache Storage here — nothing persisted to leak */
  }
}

/** Forget one score — for the verdict only a parser can give (OSMD refused the body). */
export async function evictPersistedXml(url: string): Promise<void> {
  const store = cacheStore();
  if (!store) return;
  try {
    await (await store).delete(asRequestKey(url));
  } catch {
    /* nothing to evict, or storage gone — either way it won't be served */
  }
}

export async function writePersistedXml(url: string, xml: string): Promise<void> {
  const store = cacheStore();
  if (!store) return;
  if (!looksLikeMusicXml(xml)) return; // never persist a non-score under a score's URL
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
