import { describe, expect, it } from "vitest";
import { STUDIO_LAYOUT_META, STUDIO_LAYOUTS, useStudioLayout } from "./useStudioLayout.ts";

describe("studio layout store", () => {
  it("defaults to the classic room (and falls back without storage)", () => {
    // vitest's node env has no functional localStorage -> the loader falls back,
    // and the store stays in memory. Same contract as useA4/useHomeLayout.
    expect(useStudioLayout.getState().layout).toBe("classic");
  });

  it("holds every shipped layout, and can switch to each", () => {
    for (const l of STUDIO_LAYOUTS) {
      useStudioLayout.getState().setLayout(l);
      expect(useStudioLayout.getState().layout).toBe(l);
    }
    useStudioLayout.getState().setLayout("classic");
  });

  // Asserted as invariants rather than as a fixed list: the roster is meant to
  // grow, and a test that pins the exact names fails on every addition without
  // ever having caught a bug.
  it("keeps the registry and the id list in step", () => {
    expect(STUDIO_LAYOUTS).toEqual(STUDIO_LAYOUT_META.map((m) => m.id));
    expect(new Set(STUDIO_LAYOUTS).size).toBe(STUDIO_LAYOUTS.length);
    expect(STUDIO_LAYOUTS).toContain("classic");
  });

  it("gives every room a name and a reason to pick it", () => {
    for (const m of STUDIO_LAYOUT_META) {
      expect(m.name.length).toBeGreaterThan(0);
      // The blurb is the picker's whole value — it says who the room is for.
      expect(m.blurb.length).toBeGreaterThan(20);
      expect(m.blurb.trim().endsWith(".")).toBe(true);
    }
  });
});
