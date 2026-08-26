import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evictPersistedXml, looksLikeMusicXml, readPersistedXml, writePersistedXml } from "./xmlStore.ts";

const PARTWISE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0"><part-list/><part id="P1"/></score-partwise>`;
const TIMEWISE = `<?xml version="1.0"?>\n<score-timewise>\n</score-timewise>`;
const PORTAL = `<!DOCTYPE html><html><head><title>Sign in to Wi-Fi</title></head><body>Welcome</body></html>`;

/** A Map-backed stand-in for one Cache Storage cache (vitest's node env has none). */
function fakeCaches() {
  const store = new Map<string, Response>();
  const cache = {
    match: async (key: string) => store.get(key)?.clone(),
    put: async (key: string, res: Response) => void store.set(key, res),
    keys: async () => [...store.keys()].map((k) => new Request(k)),
    delete: async (key: string | Request) => store.delete(typeof key === "string" ? key : key.url),
  };
  return { caches: { open: async () => cache }, store };
}

describe("looksLikeMusicXml — what may live under a score's URL", () => {
  it("accepts either MusicXML root element, prolog and all", () => {
    expect(looksLikeMusicXml(PARTWISE)).toBe(true);
    expect(looksLikeMusicXml(TIMEWISE)).toBe(true);
    expect(looksLikeMusicXml("<score-partwise/>")).toBe(true);
  });

  it("accepts a compressed .mxl (a zip OSMD can also load)", () => {
    expect(looksLikeMusicXml("PK\u0003\u0004rest-of-zip")).toBe(true);
  });

  it("rejects the bodies a 200 can smuggle in — a portal page, JSON, nothing", () => {
    expect(looksLikeMusicXml(PORTAL)).toBe(false);
    expect(looksLikeMusicXml('{"detail":"not found"}')).toBe(false);
    expect(looksLikeMusicXml("")).toBe(false);
    // Mentioning the element in prose is not a root element.
    expect(looksLikeMusicXml("<p>score-partwise files go here</p>")).toBe(false);
  });
});

describe("the durable MusicXML tier", () => {
  const URL_ = "https://api.example.test/v1/scores/abc/musicxml";
  let store: Map<string, Response>;
  beforeEach(() => {
    const fake = fakeCaches();
    store = fake.store;
    vi.stubGlobal("caches", fake.caches);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("persists a score and reads it back", async () => {
    await writePersistedXml(URL_, PARTWISE);
    expect(store.size).toBe(1);
    await expect(readPersistedXml(URL_)).resolves.toBe(PARTWISE);
  });

  it("refuses to persist a non-score 200 body under the score's URL", async () => {
    await writePersistedXml(URL_, PORTAL);
    expect(store.size).toBe(0);
    await expect(readPersistedXml(URL_)).resolves.toBeNull();
  });

  it("heals an entry poisoned before the write-side check existed", async () => {
    store.set(URL_, new Response(PORTAL, { headers: { "Content-Type": "application/xml" } }));
    // Served before the network with no TTL, this would have bricked the score for good.
    await expect(readPersistedXml(URL_)).resolves.toBeNull();
    expect(store.has(URL_)).toBe(false);
  });

  it("evicts on request — the parser's verdict, which the sniff can't give", async () => {
    await writePersistedXml(URL_, PARTWISE);
    await evictPersistedXml(URL_);
    expect(store.size).toBe(0);
    await expect(readPersistedXml(URL_)).resolves.toBeNull();
  });
});
