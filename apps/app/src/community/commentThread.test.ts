// The server bounds a thread to its newest fifty and offers `before_id` to walk
// back; the app asked for neither, so a sixty-comment post silently showed fifty
// under a header that said sixty. A full page is the only signal that more exist.
import { describe, expect, it } from "vitest";

import type { PostComment } from "../api/community.ts";
import { earliestId, prependEarlier, threadFromPage } from "./commentThread.ts";

const c = (id: number): PostComment => ({
  id,
  text: `c${id}`,
  created_at: "2026-09-13T00:00:00Z",
  author: { username: "anna", display_name: "Anna", instrument: "", avatar: "" } as never,
});

describe("comment thread paging", () => {
  it("offers earlier comments only when the page came back full", () => {
    expect(threadFromPage([c(1), c(2)], 3).more).toBe(false);
    expect(threadFromPage([c(1), c(2), c(3)], 3).more).toBe(true);
    expect(threadFromPage([], 3).more).toBe(false);
  });

  it("pages back from the oldest comment on screen", () => {
    const t = threadFromPage([c(48), c(49), c(50)], 3);
    expect(earliestId(t)).toBe(48);
    const older = prependEarlier(t, [c(45), c(46), c(47)], 3);
    expect(older.comments.map((x) => x.id)).toEqual([45, 46, 47, 48, 49, 50]);
    expect(older.more).toBe(true);
    const end = prependEarlier(older, [c(44)], 3);
    expect(end.comments.map((x) => x.id)).toEqual([44, 45, 46, 47, 48, 49, 50]);
    expect(end.more).toBe(false);
  });

  it("never shows a comment twice when one moved pages between requests", () => {
    const t = threadFromPage([c(48), c(49), c(50)], 3);
    const older = prependEarlier(t, [c(47), c(48), c(49)], 3);
    expect(older.comments.map((x) => x.id)).toEqual([47, 48, 49, 50]);
  });
});
