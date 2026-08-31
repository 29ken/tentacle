import { describe, expect, it } from "vitest";
import { STUDIO_LAYOUTS, useStudioLayout } from "./useStudioLayout.ts";

describe("studio layout store", () => {
  it("defaults to the classic room (and falls back without storage)", () => {
    // vitest's node env has no functional localStorage -> the loader falls back,
    // and the store stays in memory. Same contract as useA4/useHomeLayout.
    expect(useStudioLayout.getState().layout).toBe("classic");
  });

  it("holds every shipped layout, and classic is one of them", () => {
    expect(STUDIO_LAYOUTS).toEqual(["classic", "focus", "dashboard", "journal"]);
    for (const l of STUDIO_LAYOUTS) {
      useStudioLayout.getState().setLayout(l);
      expect(useStudioLayout.getState().layout).toBe(l);
    }
    useStudioLayout.getState().setLayout("classic");
  });
});
