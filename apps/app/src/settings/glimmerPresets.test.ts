import { describe, expect, it } from "vitest";
import { MULTI_COST, PULL_COST } from "../skins/deep/glimmers.ts";
import { GLIMMER_PRESETS } from "./glimmerPresets.ts";

describe("the testing dial's glimmer presets", () => {
  /**
   * The dial promises "one draw" and "the bundle"; each preset has to afford what
   * it is named for at TODAY'S price, whatever that is. Literals did not: repriced
   * from 130 to 150, the one-draw preset left Draw ×1 disabled.
   */
  it("afford one draw and the bundle of five", () => {
    const [none, one, bundle, many] = GLIMMER_PRESETS;
    expect(none).toBe(0);
    expect(one).toBeGreaterThanOrEqual(PULL_COST);
    expect(one).toBeLessThan(2 * PULL_COST); // one draw, not two
    expect(bundle).toBeGreaterThanOrEqual(MULTI_COST);
    expect(many).toBeGreaterThanOrEqual(40 * PULL_COST);
  });
});
