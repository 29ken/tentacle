// The server closed GET /community/users/{u}/repertoire to signed-in players, and
// every caller of this helper swallows a rejection into "no pieces saved" — so a
// helper that forgot the bearer token would empty every repertoire surface in the
// app without a single visible error. Pin the header on the wire.
import { afterEach, describe, expect, it, vi } from "vitest";

import { community } from "./community.ts";

afterEach(() => vi.unstubAllGlobals());

describe("community.repertoire", () => {
  it("sends the bearer token the server now requires", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(url), auth: headers.get("Authorization") });
      return new Response(JSON.stringify({ repertoire: [] }), { status: 200 });
    });

    await community.repertoire("anna", "tok-123");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toContain("/community/users/anna/repertoire");
    expect(seen[0]!.auth).toBe("Bearer tok-123");
  });
});
