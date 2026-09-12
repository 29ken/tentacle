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
