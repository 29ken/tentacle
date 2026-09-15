import { describe, expect, it } from "vitest";
import { isDrawnSnapshot, trimToBudget } from "./cacheBudget.ts";

/** A cache entry whose "size" is a character count, as both score caches measure themselves. */
const entry = (chars: number) => ({ chars });
const sizeOf = (v: { chars: number }) => v.chars;

const build = (sizes: Record<string, number>) =>
  new Map(Object.entries(sizes).map(([k, n]) => [k, entry(n)]));

describe("trimToBudget", () => {
  it("still honours the entry count", () => {
    const m = build({ a: 1, b: 1, c: 1, d: 1 });
    trimToBudget(m, 2, 1_000, sizeOf);
    expect([...m.keys()]).toEqual(["c", "d"]);
  });

  /**
   * The failure this exists for: twenty entries can be twenty whole engraved scores. A count
   * cap lets that through — every entry is one — and the map is module scope, so nothing an
   * unmount does releases it.
   */
  it("evicts oldest-first until the total size is inside the budget", () => {
    const m = build({ a: 5, b: 5, c: 5, d: 5 });
    trimToBudget(m, 20, 12, sizeOf);
    expect([...m.keys()]).toEqual(["c", "d"]); // 10 chars, the newest two
  });

  it("leaves a cache that is already inside both budgets alone", () => {
    const m = build({ a: 2, b: 3 });
    trimToBudget(m, 20, 100, sizeOf);
    expect([...m.keys()]).toEqual(["a", "b"]);
  });

  it("keeps the newest entry even when it alone is over budget", () => {
    // That entry is the score being read right now; evicting it would cost a re-render to
    // free memory the reader is about to allocate again.
    const m = build({ a: 1, huge: 900 });
    trimToBudget(m, 20, 100, sizeOf);
    expect([...m.keys()]).toEqual(["huge"]);
  });

  it("counts an entry whose size is not known yet as nothing", () => {
    // The XML tier inserts before the body has arrived, so its size is 0 until it resolves.
    const m = build({ a: 40, pending: 0 });
    trimToBudget(m, 20, 50, sizeOf);
    expect([...m.keys()]).toEqual(["a", "pending"]);
  });

  it("survives a size function that answers with nonsense", () => {
    const m = new Map<string, { chars: number }>([
      ["a", { chars: NaN }],
      ["b", { chars: -10 }],
    ]);
    trimToBudget(m, 20, 5, sizeOf);
    expect(m.size).toBe(2);
  });
});

describe("isDrawnSnapshot", () => {
  it("keeps a render only if it actually drew — a blank one would skip the spinner next time", () => {
    // A render into a momentarily zero-sized container draws nothing and heals on the retry,
    // but the cache write ran regardless; the next open then painted the blank entry and,
    // seeing "a cached sheet", showed no progress at all for the whole parse and layout.
    expect(isDrawnSnapshot('<div><svg id="osmdSvgPage1" width="700"></svg></div>', 990)).toBe(true);
    expect(isDrawnSnapshot("", 0), "an empty host").toBe(false);
    expect(isDrawnSnapshot("<div></div>", 40), "markup with no notation").toBe(false);
    expect(isDrawnSnapshot("<svg></svg>", 0), "a degenerate, unsized render").toBe(false);
  });
});
