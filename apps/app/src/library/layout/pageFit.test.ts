import { describe, expect, it } from "vitest";
import { densestPageMeasures } from "./pageFit.ts";

describe("densestPageMeasures", () => {
  it("counts the whole piece as one page when there are no breaks", () => {
    // [1..40] inclusive is 40 measures on a single page.
    expect(densestPageMeasures([], 1, 40)).toBe(40);
  });

  it("measures a page as [start, nextBreak) and the tail as [lastBreak, last]", () => {
    // Breaks at 11 and 26 over measures 1..40:
    //   page 0 = [1,11)  = 10, page 1 = [11,26) = 15, page 2 = [26,41) = 15 → densest 15.
    expect(densestPageMeasures([11, 26], 1, 40)).toBe(15);
  });

  it("finds the fullest page wherever it is", () => {
    // [1,5)=4, [5,25)=20, [25,30)=5 → the middle page is the binding constraint.
    expect(densestPageMeasures([5, 25], 1, 29)).toBe(20);
  });

  it("honours a pickup-numbered first measure (0)", () => {
    // From 0: [0,4)=4, [4,10]=6 → 6.
    expect(densestPageMeasures([4], 0, 9)).toBe(6);
  });

  it("ignores breaks at/before the first measure and past the last", () => {
    // 1 is a no-op (page 0 starts there); 99 is past the end. Only 21 splits.
    expect(densestPageMeasures([1, 21, 99], 1, 40)).toBe(20);
  });

  it("dedupes and sorts a malformed break set — never a negative or doubled span", () => {
    // Two breaks reported at 21, out of order with 11 → same as a clean [11,21].
    expect(densestPageMeasures([21, 11, 21], 1, 40)).toBe(20);
  });

  it("returns 0 for an unusable range rather than a negative count", () => {
    expect(densestPageMeasures([5], 40, 1)).toBe(0);
    expect(densestPageMeasures([5], Number.NaN, 40)).toBe(0);
    expect(densestPageMeasures([5], 1, Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("drops a non-finite break without disturbing the rest", () => {
    expect(densestPageMeasures([11, Number.NaN, 26], 1, 40)).toBe(15);
  });
});
