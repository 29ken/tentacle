import { describe, expect, it } from "vitest";
import {
  forgetRows,
  KEEP_LAYOUTS_PER_DOC,
  overBudget,
  PAGE_STORE_BUDGET_BYTES,
  reconcileIndex,
  recordPage,
  safeSeg,
  staleLayouts,
  totalBytes,
  touchLayout,
  type PageIndexRow,
} from "./pageStoreIndex.ts";

const row = (
  docId: string,
  layoutKey: string,
  bytes: number,
  lastUsed: number,
  pages = 1,
): PageIndexRow => ({ docId, layoutKey, bytes, pages, lastUsed });

const pairs = (rows: readonly PageIndexRow[]): string[] =>
  rows.map((r) => `${r.docId}/${r.layoutKey}`);

describe("touchLayout", () => {
  it("creates a row the first time a pair is seen", () => {
    const out = touchLayout([], "doc", "L1", 100);
    expect(out).toEqual([{ docId: "doc", layoutKey: "L1", bytes: 0, pages: 0, lastUsed: 100 }]);
  });

  it("refreshes lastUsed without disturbing the stored size", () => {
    const out = touchLayout([row("doc", "L1", 900, 1)], "doc", "L1", 500);
    expect(out).toEqual([{ docId: "doc", layoutKey: "L1", bytes: 900, pages: 1, lastUsed: 500 }]);
  });

  it("does not mutate the index it was given", () => {
    const index = [row("doc", "L1", 900, 1)];
    touchLayout(index, "doc", "L1", 500);
    expect(index[0].lastUsed).toBe(1);
  });

  it("keeps other documents and other layouts untouched", () => {
    const index = [row("a", "L1", 10, 1), row("b", "L1", 20, 2)];
    const out = touchLayout(index, "a", "L2", 9);
    expect(pairs(out)).toEqual(["a/L1", "b/L1", "a/L2"]);
    expect(out.find((r) => r.docId === "b")!.lastUsed).toBe(2);
  });
});

describe("recordPage", () => {
  it("adds the bytes and counts the page", () => {
    const out = recordPage([row("doc", "L1", 300, 1, 1)], "doc", "L1", 200, 7);
    expect(out[0]).toEqual({ docId: "doc", layoutKey: "L1", bytes: 500, pages: 2, lastUsed: 7 });
  });

  it("starts a pair that was never touched", () => {
    const out = recordPage([], "doc", "L1", 250, 7);
    expect(out[0]).toEqual({ docId: "doc", layoutKey: "L1", bytes: 250, pages: 1, lastUsed: 7 });
  });

  it("ignores a negative size rather than shrinking the total", () => {
    const out = recordPage([row("doc", "L1", 300, 1)], "doc", "L1", -50, 7);
    expect(out[0].bytes).toBe(300);
  });
});

describe("totalBytes", () => {
  it("sums every row", () => {
    expect(totalBytes([row("a", "L1", 100, 1), row("b", "L1", 250, 2)])).toBe(350);
  });

  it("is zero for an empty cache", () => {
    expect(totalBytes([])).toBe(0);
  });
});

describe("forgetRows", () => {
  it("removes exactly the pairs handed to it", () => {
    const index = [row("a", "L1", 1, 1), row("a", "L2", 1, 2), row("b", "L1", 1, 3)];
    expect(pairs(forgetRows(index, [index[1]]))).toEqual(["a/L1", "b/L1"]);
  });

  it("keeps a same-named layout belonging to a different document", () => {
    const index = [row("a", "L1", 1, 1), row("b", "L1", 1, 2)];
    expect(pairs(forgetRows(index, [row("a", "L1", 1, 1)]))).toEqual(["b/L1"]);
  });

  it("is a no-op for rows that are not there", () => {
    const index = [row("a", "L1", 1, 1)];
    expect(pairs(forgetRows(index, [row("z", "L9", 1, 1)]))).toEqual(["a/L1"]);
  });
});

describe("staleLayouts", () => {
  it("keeps nothing else when the allowance is one", () => {
    const index = [row("a", "P", 1, 5), row("a", "L", 1, 4)];
    expect(pairs(staleLayouts(index, "a", "P", 1))).toEqual(["a/L"]);
  });

  it("keeps the most recent other layout at the default allowance of two", () => {
    const index = [row("a", "P", 1, 9), row("a", "L", 1, 5), row("a", "OLD", 1, 1)];
    expect(pairs(staleLayouts(index, "a", "P", KEEP_LAYOUTS_PER_DOC))).toEqual(["a/OLD"]);
  });

  it("never reports the layout being opened", () => {
    const index = [row("a", "P", 1, 1), row("a", "L", 1, 9), row("a", "M", 1, 8)];
    expect(pairs(staleLayouts(index, "a", "P", 2))).toEqual(["a/M"]);
  });

  it("leaves other documents alone", () => {
    const index = [row("a", "P", 1, 9), row("b", "L", 1, 1), row("b", "M", 1, 2)];
    expect(pairs(staleLayouts(index, "a", "P", 1))).toEqual([]);
  });

  it("reports nothing when the document has only the layout being opened", () => {
    expect(staleLayouts([row("a", "P", 1, 1)], "a", "P", 2)).toEqual([]);
  });
});

describe("overBudget", () => {
  it("evicts nothing while the cache fits", () => {
    expect(overBudget([row("a", "L", 100, 1)], 1000)).toEqual([]);
  });

  it("drops least-recently-used rows until the total fits", () => {
    const index = [row("a", "L", 100, 3), row("b", "L", 100, 1), row("c", "L", 100, 2)];
    expect(pairs(overBudget(index, 150))).toEqual(["b/L", "c/L"]);
  });

  it("never evicts the pair being read right now", () => {
    const index = [row("open", "L", 500, 1), row("other", "L", 100, 9)];
    // `open` is both the oldest and the biggest — protection has to beat both.
    expect(pairs(overBudget(index, 200, { docId: "open", layoutKey: "L" }))).toEqual(["other/L"]);
  });

  it("protects only the matching layout of the protected document", () => {
    const index = [row("open", "P", 300, 1), row("open", "L", 300, 2)];
    expect(pairs(overBudget(index, 100, { docId: "open", layoutKey: "P" }))).toEqual(["open/L"]);
  });

  it("stops as soon as the total fits rather than emptying the cache", () => {
    const index = [row("a", "L", 100, 1), row("b", "L", 100, 2), row("c", "L", 100, 3)];
    expect(pairs(overBudget(index, 250))).toEqual(["a/L"]);
  });

  it("has a budget big enough for a fully cached 200-page scan in both orientations", () => {
    const scan = 200 * 300 * 1024; // ~300KB a page, the raster cache's own figure
    expect(PAGE_STORE_BUDGET_BYTES).toBeGreaterThan(scan * KEEP_LAYOUTS_PER_DOC);
  });
});

describe("reconcileIndex", () => {
  const disk = (docDir: string, layoutDir: string, bytes: number, pages = 1, mtime = 0) => ({
    docDir,
    layoutDir,
    bytes,
    pages,
    mtime,
  });

  it("replaces a row's guessed size with what the files actually measure", () => {
    // The reopened-after-a-localStorage-reap shape: the row exists but stayed at 0 bytes
    // because its pages were restored from disk, never written. Left alone, the budget
    // compares its cap against 0 and the cache grows for ever.
    const out = reconcileIndex([row("doc", "1024x1298:v:2", 0, 7, 0)], [
      disk("doc", "1024x1298_v_2", 5_000_000, 17),
    ]);
    expect(out).toEqual([
      { docId: "doc", layoutKey: "1024x1298:v:2", bytes: 5_000_000, pages: 17, lastUsed: 7 },
    ]);
  });

  it("adopts a directory no row remembers, aged by its newest file", () => {
    const out = reconcileIndex([], [disk("doc", "1024x1298_v_2", 900, 3, 42)]);
    expect(out).toEqual([
      { docId: "doc", layoutKey: "1024x1298_v_2", bytes: 900, pages: 3, lastUsed: 42 },
    ]);
  });

  it("an adopted orphan's folded names still resolve to the same directory (safeSeg is idempotent)", () => {
    expect(safeSeg(safeSeg("1024x1298:v:2"))).toBe(safeSeg("1024x1298:v:2"));
  });

  it("drops a row whose directory is gone", () => {
    expect(reconcileIndex([row("doc", "L", 900, 1)], [])).toEqual([]);
  });

  it("merges a real row with the adopted orphan of the same directory, keeping the newer identity", () => {
    // A directory adopted under folded names in one session, then opened for real in a
    // later one: both rows fold to the same directory and must not double-count it —
    // evicting one would delete the files the other still believes in.
    const index = [
      row("doc", "1024x1298_v_2", 800, 1), // the adopted orphan
      row("doc", "1024x1298:v:2", 0, 9), // the real key, touched more recently
    ];
    const out = reconcileIndex(index, [disk("doc", "1024x1298_v_2", 800, 2)]);
    expect(out).toEqual([
      { docId: "doc", layoutKey: "1024x1298:v:2", bytes: 800, pages: 2, lastUsed: 9 },
    ]);
  });

  it("feeds overBudget real totals: a cache the index under-counted evicts after reconciling", () => {
    const index = [row("a", "L", 0, 1), row("b", "L", 0, 2)]; // says 0 bytes — never evicts
    expect(overBudget(index, 100)).toEqual([]);
    const out = reconcileIndex(index, [disk("a", "L", 90), disk("b", "L", 90)]);
    expect(pairs(overBudget(out, 100))).toEqual(["a/L"]);
  });
});
