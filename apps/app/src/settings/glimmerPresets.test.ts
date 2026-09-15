import { readFileSync } from "node:fs";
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

  /**
   * The list being right is not the dial being right. The numbers went stale the
   * first time because a commit written on an older base put the literals back
   * over a version that had already read the prices — and the module above would
   * pass unchanged through a repeat of exactly that, with the dial once more
   * rendering its own four numbers. So the call site is read as source, the way
   * ui/BottomNav.test.ts reads its gesture: the shortcuts under the Glimmers
   * field must be rendered from GLIMMER_PRESETS and carry no literal amounts.
   */
  it("are what the testing dial renders, not a list of its own", () => {
    const src = readFileSync(new URL("./SettingsView.tsx", import.meta.url), "utf8");
    const at = src.indexOf('aria-label="Glimmers to hold"');
    expect(at, "the Glimmers field is gone").toBeGreaterThan(-1);
    // From the field to the end of the fragment that holds it and its shortcuts.
    const dial = src.slice(at, src.indexOf("</>", at));
    expect(dial).toContain("GLIMMER_PRESETS.map(");
    // Any array literal of amounts in this block IS the stale list coming back,
    // whatever numbers it carries this time.
    expect(dial).not.toMatch(/\[\s*\d[\d\s,]*\]/);
  });
});
