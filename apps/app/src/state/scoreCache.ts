/**
 * Durable note-timeline cache, backed by the Cache Storage API.
 *
 * The live play-along needs a piece's note timeline (`/scores/{id}/notes` or the
 * library `/notes`) to grade you on-device. api/client keeps an in-memory map so
 * the same piece isn't re-fetched within a session, but that map dies on restart —
 * so a phone that practised a piece yesterday could not start a live take today
 * without the server. This adds a second tier that survives app restarts: a piece
 * whose timeline has been fetched once renders and grades fully offline, exactly
 * like the durable MusicXML cache (omr/xmlStore) already does for the notation.
 *
 * Degrades gracefully — if Cache Storage is unavailable (older webview, insecure
 * context) every call is a quiet no-op and the in-memory cache still applies.
 */
import type { ScoreTimeline } from "../api/client.ts";

const CACHE_NAME = "tentacle-timeline-v1";
/** Cap stored timelines — each is a few KB→tens of KB of JSON; trims oldest first. */
const MAX_ENTRIES = 120;

function cacheStore(): Promise<Cache> | null {
  try {
    if (typeof caches === "undefined") return null;
    return caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** Cache Storage keys must be URLs; namespace the piece key onto a synthetic origin. */
function asRequestKey(key: string): string {
  return `https://timeline.cache/${encodeURIComponent(key)}`;
}

/**
 * A timeline is only usable if it has a playable note array — guard against a
 * truncated/garbled persisted blob so a bad entry falls through to the network
 * instead of feeding the live grader an empty score.
 */
export function isValidTimeline(x: unknown): x is ScoreTimeline {
  return (
    typeof x === "object" &&
    x !== null &&
    Array.isArray((x as ScoreTimeline).notes) &&
    typeof (x as ScoreTimeline).tempo_bpm === "number"
  );
}

export async function readPersistedTimeline(key: string): Promise<ScoreTimeline | null> {
  const store = cacheStore();
  if (!store) return null;
  try {
    const res = await (await store).match(asRequestKey(key));
    if (!res) return null;
    const data: unknown = await res.json();
    return isValidTimeline(data) ? data : null;
  } catch {
    return null;
  }
}

export async function writePersistedTimeline(key: string, timeline: ScoreTimeline): Promise<void> {
  const store = cacheStore();
  if (!store) return;
  try {
    const cache = await store;
    await cache.put(
      asRequestKey(key),
      new Response(JSON.stringify(timeline), {
        headers: { "Content-Type": "application/json" },
      }),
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

/** Whether a piece's timeline is already on disk (for the prefetch's skip check). */
export async function hasPersistedTimeline(key: string): Promise<boolean> {
  const store = cacheStore();
  if (!store) return false;
  try {
    return Boolean(await (await store).match(asRequestKey(key)));
  } catch {
    return false;
  }
}
