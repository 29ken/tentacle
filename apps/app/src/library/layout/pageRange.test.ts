import { describe, expect, it } from "vitest";
import { pageRangeLabel } from "./pageRange.ts";

describe("pageRangeLabel", () => {
  it("names both leaves of an open book", () => {
    expect(pageRangeLabel(2, 3)).toBe("2–3");
    expect(pageRangeLabel(1, 2)).toBe("1–2");
  });

  it("prints a lone page as a bare number", () => {
    // Portrait, the lone cover, and the odd last leaf of a spread all land here.
    expect(pageRangeLabel(3, 3)).toBe("3");
    expect(pageRangeLabel(1, 1)).toBe("1");
  });

  it("falls back to the first page rather than print a reversed range", () => {
    expect(pageRangeLabel(4, 2)).toBe("4");
    expect(pageRangeLabel(0, 0)).toBe("1");
  });
});
