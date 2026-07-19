import { describe, expect, it } from "vitest";
import { resolveBreaks } from "./pageBreaks.ts";
import {
  addBreak,
  baseSource,
  breakKey,
  EMPTY_OVERRIDES,
  isEmptyOverrides,
  normalize,
  overridesForTarget,
  parseOverrides,
  removalBlockedReason,
  removeBreak,
  resolveWithSources,
  serializeOverrides,
  type BreakContext,
} from "./breakOverrides.ts";

const computedCtx: BreakContext = { publisher: [], computed: [9, 17, 25], first: 1, last: 32 };
const publisherCtx: BreakContext = { publisher: [8, 16], computed: [9, 17], first: 1, last: 32 };

const ok = (r: ReturnType<typeof addBreak>) => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.overrides;
};
const err = (r: ReturnType<typeof addBreak>) => {
  if (r.ok) throw new Error("expected a rejection");
  return r.error;
};

describe("normalize", () => {
  it("sorts, dedupes and drops non-integers", () => {
    expect(normalize({ added: [5, 2, 5, 2.5], removed: [9, 9] })).toEqual({
      added: [2, 5],
      removed: [9],
    });
  });

  it("keeps the two lists disjoint, with added winning", () => {
    expect(normalize({ added: [7], removed: [7, 8] })).toEqual({ added: [7], removed: [8] });
  });
});

describe("resolveWithSources", () => {
  it("agrees with resolveBreaks on the SET, for every source mix", () => {
    const cases: [BreakContext, { added: number[]; removed: number[] }][] = [
      [computedCtx, EMPTY_OVERRIDES],
      [computedCtx, { added: [5], removed: [17] }],
      [publisherCtx, EMPTY_OVERRIDES],
      [publisherCtx, { added: [20], removed: [8] }],
      [publisherCtx, { added: [1], removed: [] }], // first-measure break, dropped by both
    ];
    for (const [ctx, o] of cases) {
      const mine = resolveWithSources(ctx, o).map((b) => b.measure);
      const theirs = resolveBreaks({
        publisher: [...ctx.publisher],
        heuristic: [...ctx.computed],
        overrides: normalize(o),
        firstMeasure: ctx.first,
      });
      expect(mine).toEqual(theirs);
    }
  });

  it("labels a trusted publisher layout as the publisher's", () => {
    expect(resolveWithSources(publisherCtx, EMPTY_OVERRIDES)).toEqual([
      { measure: 8, source: "publisher" },
      { measure: 16, source: "publisher" },
    ]);
    expect(baseSource(publisherCtx)).toBe("publisher");
  });

  it("admits a guess when there is no trusted layout", () => {
    expect(resolveWithSources(computedCtx, EMPTY_OVERRIDES).map((b) => b.source)).toEqual([
      "computed",
      "computed",
      "computed",
    ]);
    expect(baseSource(computedCtx)).toBe("computed");
  });

  it("marks the user's own additions as theirs", () => {
    const o = ok(addBreak(EMPTY_OVERRIDES, computedCtx, 13));
    expect(resolveWithSources(computedCtx, o)).toContainEqual({ measure: 13, source: "yours" });
  });

  it("does not relabel a base break the user also typed", () => {
    const entries = resolveWithSources(publisherCtx, { added: [8], removed: [] });
    expect(entries).toContainEqual({ measure: 8, source: "publisher" });
  });
});

describe("addBreak", () => {
  it("rejects a measure outside the score, naming the range", () => {
    expect(err(addBreak(EMPTY_OVERRIDES, computedCtx, 99))).toContain("1 to 32");
    expect(err(addBreak(EMPTY_OVERRIDES, computedCtx, 0))).toContain("1 to 32");
  });

  it("rejects a non-integer", () => {
    expect(err(addBreak(EMPTY_OVERRIDES, computedCtx, Number.NaN))).toMatch(/measure number/i);
  });

  it("rejects the first measure, which cannot start a second page", () => {
    expect(err(addBreak(EMPTY_OVERRIDES, computedCtx, 1))).toMatch(/first page/i);
  });

  it("rejects a duplicate readably", () => {
    expect(err(addBreak(EMPTY_OVERRIDES, computedCtx, 17))).toBe(
      "A page already starts at measure 17.",
    );
  });

  it("re-adding a removed base break un-removes it instead of stacking an addition", () => {
    const removed = ok(removeBreak(EMPTY_OVERRIDES, computedCtx, 17));
    expect(removed).toEqual({ added: [], removed: [17] });
    expect(ok(addBreak(removed, computedCtx, 17))).toEqual(EMPTY_OVERRIDES);
  });

  it("adds in canonical order", () => {
    let o = ok(addBreak(EMPTY_OVERRIDES, computedCtx, 20));
    o = ok(addBreak(o, computedCtx, 5));
    expect(o.added).toEqual([5, 20]);
  });
});

describe("removeBreak", () => {
  it("rejects a measure that starts no page", () => {
    expect(err(removeBreak(EMPTY_OVERRIDES, computedCtx, 12))).toBe(
      "No page starts at measure 12.",
    );
  });

  it("drops our own addition rather than recording a removal on top of it", () => {
    const added = ok(addBreak(EMPTY_OVERRIDES, computedCtx, 13));
    expect(ok(removeBreak(added, computedCtx, 13))).toEqual(EMPTY_OVERRIDES);
  });

  it("refuses to remove an engraved publisher break, and says why", () => {
    const reason = err(removeBreak(EMPTY_OVERRIDES, publisherCtx, 8));
    expect(reason).toMatch(/publisher/i);
    expect(removalBlockedReason("publisher")).toBe(reason);
    expect(removalBlockedReason("computed")).toBeNull();
    expect(removalBlockedReason("yours")).toBeNull();
  });

  it("removes a computed break and the resolver honours it", () => {
    const o = ok(removeBreak(EMPTY_OVERRIDES, computedCtx, 9));
    expect(resolveWithSources(computedCtx, o).map((b) => b.measure)).toEqual([17, 25]);
  });
});

describe("overridesForTarget", () => {
  it("expresses one break set as edits over another", () => {
    expect(overridesForTarget([8, 16], [9, 16, 24])).toEqual({ added: [9, 24], removed: [8] });
  });

  it("round-trips through resolveWithSources", () => {
    const o = overridesForTarget(publisherCtx.publisher, publisherCtx.computed);
    expect(resolveWithSources(publisherCtx, o).map((b) => b.measure)).toEqual([
      ...publisherCtx.computed,
    ]);
  });

  it("is empty when the sets already agree", () => {
    expect(isEmptyOverrides(overridesForTarget([4, 8], [8, 4]))).toBe(true);
  });
});

describe("storage", () => {
  it("keys per score", () => {
    expect(breakKey("abc")).toBe("tentacle.breaks.abc");
  });

  it("round-trips", () => {
    const o = { added: [5, 2], removed: [9] };
    expect(parseOverrides(serializeOverrides(o))).toEqual({ added: [2, 5], removed: [9] });
  });

  it("treats absent, unparseable and wrongly-shaped input as no overrides", () => {
    expect(parseOverrides(null)).toEqual(EMPTY_OVERRIDES);
    expect(parseOverrides("{oops")).toEqual(EMPTY_OVERRIDES);
    expect(parseOverrides("[1,2]")).toEqual(EMPTY_OVERRIDES);
    expect(parseOverrides('{"added":"5"}')).toEqual(EMPTY_OVERRIDES);
  });

  it("drops junk entries but keeps the good ones", () => {
    expect(parseOverrides('{"added":[3,"x",4],"removed":[7]}')).toEqual({
      added: [3, 4],
      removed: [7],
    });
  });
});
