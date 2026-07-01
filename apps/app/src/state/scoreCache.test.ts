import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasPersistedTimeline,
  isValidTimeline,
  readPersistedTimeline,
  writePersistedTimeline,
} from "./scoreCache.ts";
import { timelineKey, type ScoreTimeline } from "../api/client.ts";

describe("isValidTimeline", () => {
  it("accepts a well-formed timeline (notes array + numeric tempo)", () => {
    expect(isValidTimeline({ tempo_bpm: 120, notes: [] })).toBe(true);
    expect(
      isValidTimeline({ tempo_bpm: 96, notes: [{ index: 0, pitch_name: "A4" }] }),
    ).toBe(true);
  });

  it("rejects blobs that would feed the grader an unusable score", () => {
    expect(isValidTimeline(null)).toBe(false);
    expect(isValidTimeline(undefined)).toBe(false);
    expect(isValidTimeline("not-json")).toBe(false);
    expect(isValidTimeline({ tempo_bpm: 120 })).toBe(false); // no notes
    expect(isValidTimeline({ notes: [] })).toBe(false); // no tempo
    expect(isValidTimeline({ tempo_bpm: "120", notes: [] })).toBe(false); // tempo not a number
  });
});

describe("timelineKey", () => {
  it("keys a built-in piece by its id", () => {
    expect(timelineKey("twinkle")).toBe("builtin:twinkle:");
    expect(timelineKey("twinkle", 2)).toBe("builtin:twinkle:2");
  });

  it("keys a library piece by source + id, matching the live path", () => {
    expect(timelineKey({ source: "pdmx", id: "abc" })).toBe("pdmx:abc:");
    expect(timelineKey({ source: "pdmx", id: "abc" }, 0)).toBe("pdmx:abc:0");
  });

  it("treats the soloist (no part) and part 0 as distinct keys", () => {
    expect(timelineKey({ source: "pdmx", id: "abc" })).not.toBe(
      timelineKey({ source: "pdmx", id: "abc" }, 0),
    );
  });
});

// ---- Durable Cache Storage tier (offline replay) --------------------------
// scoreCache persists timelines via the Cache Storage API (`caches`), which the
// WebView has but the vitest `node` env lacks. This in-memory stand-in exercises
// the real read/write/evict path; Response is a Node 20 global, so the JSON
// round-trip (Response.json / clone) is genuine.

const CACHE_NAME = "tentacle-timeline-v1"; // must mirror scoreCache.ts
const MAX_ENTRIES = 120; // must mirror scoreCache.ts

function keyUrl(key: string): string {
  return `https://timeline.cache/${encodeURIComponent(key)}`;
}
function reqUrl(req: RequestInfo | URL): string {
  return typeof req === "string" ? req : (req as { url: string }).url;
}

class FakeCache {
  private store = new Map<string, Response>(); // insertion order = age (oldest first)
  async match(req: RequestInfo | URL): Promise<Response | undefined> {
    const r = this.store.get(reqUrl(req));
    return r ? r.clone() : undefined; // real Cache hands back a fresh, unconsumed body
  }
  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    this.store.set(reqUrl(req), res);
  }
  async keys(): Promise<Request[]> {
    // Only .url is read downstream (passed back to delete); avoid Request-ctor URL normalization.
    return [...this.store.keys()].map((u) => ({ url: u }) as unknown as Request);
  }
  async delete(req: RequestInfo | URL): Promise<boolean> {
    return this.store.delete(reqUrl(req));
  }
  size(): number {
    return this.store.size;
  }
}

class FakeCacheStorage {
  private stores = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    let c = this.stores.get(name);
    if (!c) {
      c = new FakeCache();
      this.stores.set(name, c);
    }
    return c;
  }
}

function timeline(bpm = 90): ScoreTimeline {
  return {
    tempo_bpm: bpm,
    notes: [
      { index: 0, pitch_name: "A4", target_hz: 440, beat_start: 0, duration_beats: 1, is_rest: false },
    ],
  };
}

/** Plant a raw (possibly corrupt) entry directly in the stubbed cache. */
async function rawPut(key: string, body: string): Promise<void> {
  const store = await (caches as unknown as CacheStorage).open(CACHE_NAME);
  await store.put(keyUrl(key), new Response(body, { headers: { "Content-Type": "application/json" } }));
}

beforeEach(() => {
  vi.stubGlobal("caches", new FakeCacheStorage() as unknown as CacheStorage);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("scoreCache persistence round-trip", () => {
  it("persists a timeline and reads back an equal value (offline replay)", async () => {
    const tl = timeline(120);
    await writePersistedTimeline("builtin:twinkle:", tl);
    expect(await readPersistedTimeline("builtin:twinkle:")).toEqual(tl);
  });

  it("reports presence via hasPersistedTimeline", async () => {
    expect(await hasPersistedTimeline("builtin:x:")).toBe(false);
    await writePersistedTimeline("builtin:x:", timeline());
    expect(await hasPersistedTimeline("builtin:x:")).toBe(true);
  });

  it("returns null for a piece that was never persisted", async () => {
    expect(await readPersistedTimeline("builtin:never-seen:")).toBeNull();
  });
});

describe("scoreCache rejects a garbled blob (so it falls through to the network)", () => {
  it("drops a persisted entry that isn't a valid timeline", async () => {
    await writePersistedTimeline("builtin:bad-shape:", { foo: 1 } as unknown as ScoreTimeline);
    expect(await readPersistedTimeline("builtin:bad-shape:")).toBeNull();
  });

  it("drops a truncated (unparseable) entry without throwing", async () => {
    await rawPut("builtin:truncated:", '{"tempo_bpm":90,"notes":[{"index":0');
    expect(await readPersistedTimeline("builtin:truncated:")).toBeNull();
  });
});

describe("scoreCache eviction", () => {
  it(`trims the oldest entry once ${MAX_ENTRIES} is exceeded`, async () => {
    for (let i = 0; i <= MAX_ENTRIES; i++) {
      await writePersistedTimeline(`k${i}`, timeline(60 + i)); // MAX_ENTRIES + 1 writes
    }
    const store = (await (caches as unknown as CacheStorage).open(CACHE_NAME)) as unknown as FakeCache;
    expect(store.size()).toBe(MAX_ENTRIES);
    expect(await readPersistedTimeline("k0")).toBeNull(); // oldest trimmed
    expect(await readPersistedTimeline(`k${MAX_ENTRIES}`)).not.toBeNull(); // newest kept
  });
});

describe("scoreCache graceful degradation", () => {
  it("no-ops (never throws) when Cache Storage is unavailable", async () => {
    vi.stubGlobal("caches", undefined);
    await expect(writePersistedTimeline("k", timeline())).resolves.toBeUndefined();
    expect(await readPersistedTimeline("k")).toBeNull();
    expect(await hasPersistedTimeline("k")).toBe(false);
  });
});
