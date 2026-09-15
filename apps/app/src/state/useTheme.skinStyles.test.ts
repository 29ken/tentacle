import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  _resetSkinStylesForTests,
  ensureSkinStyles,
  skinStylesForFirstPaint,
  useTheme,
} from "./useTheme.ts";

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

  it("are in the document before the first render on a Deep launch", async () => {
    // The boot veil is painted in the skin's own surface tokens, and initTheme()
    // only STARTS the chunk loading — so a Deep launch used to paint the veil in
    // classic's colours and snap to the Deep's a few frames in, with the intro
    // already running. main.tsx must not create the root until the persisted
    // skin's sheets have arrived. No render harness, so the wiring is a scan.
    const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
    const waits = main.indexOf("skinStylesForFirstPaint().then(");
    expect(waits).toBeGreaterThan(-1);
    expect(main.indexOf("createRoot(rootEl)")).toBeGreaterThan(waits);

    // …and what it waits on is the same load initTheme() started, not a second one.
    _resetSkinStylesForTests();
    const skin = useTheme.getState().skin;
    useTheme.setState({ skin: "deep" });
    try {
      let landed = false;
      void ensureSkinStyles("deep").then(() => {
        landed = true;
      });
      const gate = skinStylesForFirstPaint().then(() => landed);
      await expect(gate).resolves.toBe(true);
    } finally {
      useTheme.setState({ skin });
    }
  });

  it("never hold the app up when the load fails", async () => {
    // A chunk that cannot be fetched — a broken bundle, nothing the player can
    // fix — leaves apply() on classic. The gate has to let the app boot there,
    // not wait forever on a rejected promise or throw out of main.tsx.
    vi.doMock("../skins/deepStyles.ts", () => {
      throw new Error("chunk missing");
    });
    _resetSkinStylesForTests();
    const skin = useTheme.getState().skin;
    useTheme.setState({ skin: "deep" });
    try {
      await expect(ensureSkinStyles("deep")).rejects.toThrow();
      await expect(skinStylesForFirstPaint()).resolves.toBeUndefined();
    } finally {
      useTheme.setState({ skin });
      vi.doUnmock("../skins/deepStyles.ts");
      _resetSkinStylesForTests();
    }
  });
});
