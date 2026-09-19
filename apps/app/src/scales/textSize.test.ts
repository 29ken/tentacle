/**
 * Settings → Text size reaches every label in this section.
 *
 * The setting scales the root font size, so text sized in rem follows it and
 * text sized in px does not — and an inline numeric `fontSize` is px. The
 * four chips here (Reset, the save-this-set-up star, the saved set-ups and the
 * routine steps) are labels the player reads, so they are rem. A glyph whose
 * font-size is its width, or an input held at 16px so iOS does not zoom it,
 * would be the exceptions; this section has neither.
 *
 * Read out of the source so a chip added later with `fontSize: 12` is what
 * fails, not a constant somebody remembered to update.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HERE = new URL("./", import.meta.url);

describe("scales text sizes", () => {
  it("sizes labels in rem, never in bare px", () => {
    const offenders: string[] = [];
    for (const name of readdirSync(HERE)) {
      if (!name.endsWith(".tsx")) continue;
      const src = readFileSync(new URL(name, HERE), "utf8");
      const lines = src.split("\n");
      lines.forEach((line, i) => {
        if (/fontSize:\s*\d/.test(line)) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
