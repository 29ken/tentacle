import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { _resetSkinStylesForTests, ensureSkinStyles } from "./useTheme.ts";

describe("the skin's stylesheets load on demand", () => {
  it("are not imported by main.tsx any more", () => {
    // A quarter-megabyte keyed on html[data-skin="deep"] used to be parsed on every
    // launch, classic included. The only importer is now the lazy chunk.
    const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
    expect(main).not.toMatch(/^import ["'].*skins\.css["'];?$/m);
    expect(main).not.toMatch(/^import ["'].*deep\.css["'];?$/m);
    const chunk = readFileSync(new URL("../skins/deepStyles.ts", import.meta.url), "utf8");
    expect(chunk).toMatch(/import ["']\.\/skins\.css["']/);
    expect(chunk).toMatch(/import ["']\.\/deep\.css["']/);
  });

  it("leave the Settings skin picker styled on the classic skin", () => {
    // The picker is how a player CHOOSES the Deep, so it renders before the
    // Deep's chunk has any reason to load. When its rules rode along in
    // skins.css, every fresh install saw two unstyled buttons whose swatch — an
    // empty span with no size of its own — was invisible. Every skin-* class the
    // picker uses must be defined in the always-loaded sheet and nowhere in the
    // lazy one.
    const settings = readFileSync(new URL("../settings/SettingsView.tsx", import.meta.url), "utf8");
    const classes = new Set(settings.match(/\bskin-[a-z-]+/g));
    expect(classes.size).toBeGreaterThanOrEqual(5);
    const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const skins = readFileSync(new URL("../skins/skins.css", import.meta.url), "utf8");
    const deep = readFileSync(new URL("../skins/deep.css", import.meta.url), "utf8");
    for (const cls of classes) {
      expect(styles, `.${cls} must be styled by styles.css`).toMatch(new RegExp(`\\.${cls}\\b`));
      expect(skins, `.${cls} must not depend on the lazy skins.css`).not.toMatch(new RegExp(`\\.${cls}\\b`));
      expect(deep, `.${cls} must not depend on the lazy deep.css`).not.toMatch(new RegExp(`\\.${cls}\\b`));
    }
  });

  it("is a no-op for classic and one shared load for the Deep", async () => {
    _resetSkinStylesForTests();
    await expect(ensureSkinStyles("classic")).resolves.toBeUndefined();
    const a = ensureSkinStyles("deep");
    const b = ensureSkinStyles("deep");
    expect(a).toBe(b); // one fetch, however many switches
    await a;
    // Once loaded, later asks resolve immediately without a fresh import.
    await expect(ensureSkinStyles("deep")).resolves.toBeUndefined();
  });
});
