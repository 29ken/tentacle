/**
 * The on-colour pairs, checked against WCAG.
 *
 * Every one of these is a saturated background with text or a glyph sitting on
 * it, and each has a LIGHT and a DARK value — which is the whole trap: a literal
 * #fff that reads fine on the light theme's blue is 2.57:1 on the dark theme's,
 * and nothing in the build says so. The class-code screen (.code-display) exists
 * to be read from across a room, so it is the one that has to hold.
 *
 * Read out of the stylesheet rather than asserted as constants, so editing the
 * palette is what fails — the same shape as deep.test.ts reading its own z-index
 * ladder out of deep.css.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

/** What a token resolves to for one selector. The palette is split over several
 *  blocks per theme, and the last declaration wins, so take the last. */
function tokenIn(selector: string, name: string): string {
  let found: string | null = null;
  let at = CSS.indexOf(`${selector} {`);
  while (at !== -1) {
    const body = CSS.slice(at, CSS.indexOf("\n}", at));
    const m = body.match(new RegExp(`${name}:\\s*([^;]+);`));
    if (m) found = m[1].trim();
    at = CSS.indexOf(`${selector} {`, at + 1);
  }
  if (found == null) throw new Error(`${name} not found in ${selector}`);
  return found;
}

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** background token, foreground token, the selector each is declared in, floor. */
const PAIRS: [string, string, string, number][] = [
  // text: class hero, join code, tab badge, assignment tick label
  ["--accent-community", "--on-accent-community", ":root", 4.5],
  ["--accent-community", "--on-accent-community", "html.dark", 4.5],
  // the notification/skin count badges, 10-11px
  ["--md-error", "--md-on-error", ":root", 4.5],
  ["--md-error", "--md-on-error", "html.dark", 4.5],
  // the daily-practice tick is a glyph, so the non-text floor applies
  ["--grade-green", "--on-grade-green", ":root", 3],
  ["--grade-green", "--on-grade-green", "html.dark", 3],
  ["--grade-green", "--on-grade-green", "html[data-cb]", 3],
  ["--grade-green", "--on-grade-green", "html[data-cb].dark", 3],
];

describe("on-colours clear WCAG in both themes", () => {
  for (const [bg, fg, sel, floor] of PAIRS) {
    it(`${fg} on ${bg} in ${sel}`, () => {
      expect(contrast(tokenIn(sel, bg), tokenIn(sel, fg))).toBeGreaterThanOrEqual(floor);
    });
  }
});
