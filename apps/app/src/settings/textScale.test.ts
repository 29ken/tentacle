/**
 * The text-size setting reaches every line of text on the Settings screen.
 *
 * The setting is a multiplier on the root font size (useTheme.textScale), so
 * only rem-sized text follows it. A numeric inline `fontSize` is px in React,
 * and px is the one unit the setting cannot move — the line looks fine at the
 * default size and simply stays small for the person who turned text up, which
 * is exactly the person the setting exists for. Nothing else in the build
 * notices, so it is counted out of the source.
 *
 * Two things are px on purpose and pass: icon-like glyphs (`aria-hidden`,
 * decoration rather than reading matter — icons keep a fixed size app-wide)
 * and the 16px guard that stops iOS zooming a focused input. Anything else
 * numeric is a regression.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = fileURLToPath(new URL(".", import.meta.url));

const sources = () =>
  readdirSync(DIR)
    .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
    .map((f) => join(DIR, f));

/** A JSX element is written across several lines; the scan wants each whole. */
const flat = (src: string) => src.replace(/\s*\n\s*/g, " ");

/** Every element carrying a numeric inline fontSize, as `file: <tag …>`. */
function pxText(): string[] {
  const out: string[] = [];
  for (const path of sources()) {
    const src = flat(readFileSync(path, "utf8"));
    // Walk each opening tag that has a numeric fontSize in its style; the tag
    // starts at the last `<` before the match and runs to the next `>`.
    const re = /fontSize:\s*(\d+(?:\.\d+)?)\b/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      const start = src.lastIndexOf("<", m.index);
      const tag = src.slice(start, src.indexOf(">", m.index) + 1);
      const glyph = /aria-hidden(?:=|\s|>)/.test(tag);
      const zoomGuard = /<input\b/.test(tag) && m[1] === "16";
      if (!glyph && !zoomGuard) out.push(`${path.slice(DIR.length)}: ${tag}`);
    }
  }
  return out;
}

describe("settings text follows the text-size setting", () => {
  it("has no px-sized text: labels, hints and captions are rem", () => {
    expect(pxText()).toEqual([]);
  });

  it("still scans: the glyph that is px on purpose is seen and allowed", () => {
    // Guards the scanner itself — if the regex stopped matching, the first
    // test would pass on an empty result and mean nothing.
    const src = flat(readFileSync(join(DIR, "SettingsView.tsx"), "utf8"));
    expect(src).toMatch(/aria-hidden="true" style=\{\{ fontSize: 18 \}\}/);
  });
});
