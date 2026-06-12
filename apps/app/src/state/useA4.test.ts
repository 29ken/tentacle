import { describe, expect, it } from "vitest";
import { A4_DEFAULT, A4_OPTIONS, loadA4, useA4 } from "./useA4.ts";

describe("shared A4 store", () => {
  it("defaults to 442 (and loadA4 falls back without storage)", () => {
    // vitest's node env has no functional localStorage -> loader falls back.
    expect(A4_DEFAULT).toBe(442);
    expect(loadA4()).toBe(442);
    expect(useA4.getState().a4).toBe(442);
  });

  it("accepts only known references, snapping junk back to the default", () => {
    useA4.getState().setA4(440);
    expect(useA4.getState().a4).toBe(440);
    useA4.getState().setA4(123);
    expect(useA4.getState().a4).toBe(A4_DEFAULT);
    expect(A4_OPTIONS).toContain(useA4.getState().a4);
  });
});
