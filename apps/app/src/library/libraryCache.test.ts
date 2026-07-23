import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryScore } from "../api/client.ts";
import type { RepertoireItem } from "../api/community.ts";
import {
  clearCachedServerDocs,
  loadCachedServerDocs,
  saveCachedServerDocs,
} from "./libraryCache.ts";

/** A tiny in-memory localStorage — vitest's node env has none of its own. */
function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const score = (uid: string, title: string): LibraryScore => ({
  uid,
  source: "imslp",
  ext_id: uid,
  title,
  musicxml_url: `/x/${uid}.xml`,
  kind: "musicxml",
});

const rep = (id: number, title: string): RepertoireItem => ({
  id,
  source: "imslp",
  ext_id: `e${id}`,
  title,
  composer: "Bach",
  instrument: "violin",
  kind: "musicxml",
  musicxml_url: `/r/${id}.xml`,
  created_at: "2026-07-22T00:00:00Z",
});

describe("library server-docs cache", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips imports and repertoire for a user", () => {
    const docs = { imports: [score("a", "Aria")], repertoire: [rep(1, "Chaconne")] };
    saveCachedServerDocs("ken", docs);
    expect(loadCachedServerDocs("ken")).toEqual(docs);
  });

  it("is namespaced per user — one account never reads another's", () => {
    saveCachedServerDocs("ken", { imports: [score("a", "Aria")], repertoire: [] });
    saveCachedServerDocs("mo", { imports: [score("b", "Badinerie")], repertoire: [] });
    expect(loadCachedServerDocs("ken")?.imports[0].title).toBe("Aria");
    expect(loadCachedServerDocs("mo")?.imports[0].title).toBe("Badinerie");
  });

  it("returns null when there is nothing cached, or no username", () => {
    expect(loadCachedServerDocs("ken")).toBeNull();
    expect(loadCachedServerDocs(null)).toBeNull();
  });

  it("clear forgets a user's cache", () => {
    saveCachedServerDocs("ken", { imports: [score("a", "Aria")], repertoire: [] });
    clearCachedServerDocs("ken");
    expect(loadCachedServerDocs("ken")).toBeNull();
  });

  it("signed out (null username) never writes", () => {
    saveCachedServerDocs(null, { imports: [score("a", "Aria")], repertoire: [] });
    expect(localStorage.getItem("tentacle.library.serverDocs.v1:null")).toBeNull();
  });

  it("tolerates a corrupt or partial payload instead of throwing", () => {
    localStorage.setItem("tentacle.library.serverDocs.v1:ken", "{not json");
    expect(loadCachedServerDocs("ken")).toBeNull();
    localStorage.setItem(
      "tentacle.library.serverDocs.v1:mo",
      JSON.stringify({ imports: [score("a", "Aria")] }), // repertoire missing
    );
    expect(loadCachedServerDocs("mo")).toEqual({ imports: [score("a", "Aria")], repertoire: [] });
  });

  it("falls back safely when storage is unavailable (node env)", () => {
    vi.unstubAllGlobals(); // no localStorage
    expect(() => saveCachedServerDocs("ken", { imports: [], repertoire: [] })).not.toThrow();
    expect(loadCachedServerDocs("ken")).toBeNull();
  });
});
