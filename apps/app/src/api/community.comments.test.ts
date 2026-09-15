// The thread was read without the bearer token, so the server answered with the
// global feed verdict (a 503 for an allowlisted tester while the feed is off) and
// skipped the block filter — a blocked author's lines came back on every read the
// app made. Pin the header and the paging parameters on the wire.
import { afterEach, describe, expect, it, vi } from "vitest";

import { COMMENT_PAGE, community } from "./community.ts";

afterEach(() => vi.unstubAllGlobals());

describe("community.comments", () => {
  it("sends the bearer token and the page it wants", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(url), auth: headers.get("Authorization") });
      return new Response(JSON.stringify({ comments: [] }), { status: 200 });
    });

    await community.comments(7, "tok-123", { limit: COMMENT_PAGE, beforeId: 41 });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.auth).toBe("Bearer tok-123");
    const url = new URL(seen[0]!.url);
    expect(url.pathname).toMatch(/\/community\/posts\/7\/comments$/);
    expect(url.searchParams.get("limit")).toBe(String(COMMENT_PAGE));
    expect(url.searchParams.get("before_id")).toBe("41");
  });
});
