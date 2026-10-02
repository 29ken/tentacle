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
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const SKINS = readFileSync(new URL("./skins/skins.css", import.meta.url), "utf8");
const DEEP = readFileSync(new URL("./skins/deep.css", import.meta.url), "utf8");

/** What a token resolves to for one selector. The palette is split over several
 *  blocks per theme, and the last declaration wins, so take the last. */
function tokenIn(selector: string, name: string, css = CSS): string {
  let found: string | null = null;
  let at = css.indexOf(`${selector} {`);
  while (at !== -1) {
    const body = css.slice(at, css.indexOf("\n}", at));
    const m = body.match(new RegExp(`${name}:\\s*([^;]+);`));
    if (m) found = m[1].trim();
    at = css.indexOf(`${selector} {`, at + 1);
  }
  if (found == null) throw new Error(`${name} not found in ${selector}`);
  return found;
}

/** …and the colour that token ends up painting: both dark palettes declare the
 *  grade INK as the grade hue (`--grade-green-on: var(--grade-green)`), so a
 *  pair can only be measured once that indirection has been followed. */
function colorIn(selector: string, name: string, css = CSS): string {
  let v = tokenIn(selector, name, css);
  for (let hops = 0; v.startsWith("var(") && hops < 4; hops++) {
    v = tokenIn(selector, v.slice(4, v.indexOf(")")).trim(), css);
  }
  return v;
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
  // brass as TEXT: the darker cut every caption/kicker/label set in brass uses.
  // The brand --accent itself is 3.6:1 on the parchment — a fill or a glyph, not
  // a word — and this is the token that keeps the words off it.
  ["--md-surface", "--accent-text", ":root", 4.5],
  ["--md-surface", "--accent-text", "html.dark", 4.5],
];

/**
 * The other grade pair — the one that carries the words.
 *
 * `--grade-*-on` is ink for the PALE container and `--on-grade-*` is ink for the
 * filled swatch; one letter apart, and mixing them up is invisible until someone
 * turns the palette on. Every .chip.grade-*, .grade-tag.grade-*,
 * .chord-pitch.grade-* and .sk-grade-* is this pair — the feed's score, the
 * report's grade word, the live strip's note chips — and the ::before shape glyph
 * inherits the same colour, so when it fails there is nothing left to read the
 * grade from at all. Checked in both themes and in both palettes: the colourblind
 * one is built for the players least able to fall back on hue.
 */
for (const sel of [":root", "html.dark", "html[data-cb]", "html[data-cb].dark"]) {
  for (const hue of ["green", "yellow", "red"]) {
    PAIRS.push([`--grade-${hue}-container`, `--grade-${hue}-on`, sel, 4.5]);
  }
}

describe("on-colours clear WCAG in both themes", () => {
  for (const [bg, fg, sel, floor] of PAIRS) {
    it(`${fg} on ${bg} in ${sel}`, () => {
      expect(contrast(colorIn(sel, bg), colorIn(sel, fg))).toBeGreaterThanOrEqual(floor);
    });
  }
  // The Deep skin re-points --accent-text at its own teal rather than inherit
  // the brass — so the teal has to carry text on the skin's page by itself.
  for (const sel of ['html[data-skin="deep"]', 'html[data-skin="deep"].dark']) {
    it(`--accent-text on --md-surface in ${sel}`, () => {
      const bg = colorIn(sel, "--md-surface", DEEP);
      const fg = colorIn(sel, "--accent-text", DEEP);
      expect(contrast(bg, fg)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

/**
 * Where brass is a WORD, it is --accent-text; --accent is for fills, borders,
 * rings and glyphs. These are the rules that colour text: a caption, a kicker,
 * a tab label, a link-styled button, a picked row's title. A new `color:
 * var(--accent)` on one of them puts a 3.6:1 word back on the parchment, so
 * the rule bodies are read here rather than trusted. The brand dot, the medal
 * ring, the icon discs and the nav's active ICON are deliberately absent —
 * non-text, 3:1 floor, which the brass clears.
 */
describe("brass text uses the text cut", () => {
  const TEXT_RULES: [string, string][] = [
    ["styles.css", ".badge-slot-tag"],
    ["styles.css", ".acct-bar.is-today em"],
    ["styles.css", ".acct-glim"],
    ["styles.css", ".acct-quest-meta em"],
    ["styles.css", ".acct-medal-caption"],
    ["styles.css", ".acct-medal-new"],
    ["styles.css", ".acct-bar-btn.is-selected em"],
    ["styles.css", ".acct-milestone-kind.is-saved"],
    ["styles.css", ".practice-music-link"],
    ["styles.css", ".studio-now-kicker"],
    ["styles.css", ".picker-row-on .picker-row-go"],
    ["styles.css", ".picker-row-on .picker-row-title"],
    ["styles.css", ".hb-tile-go"],
    ["styles.css", ".bottom-nav-item.active .bottom-nav-label"],
    ["styles.css", ".lib-sheet-new"],
    ["skins/skins.css", ".sk-more"],
    ["skins/skins.css", ".sk-spot-kicker"],
    ["skins/skins.css", ".sk-tile-go"],
  ];
  const sheet = (name: string) => (name === "styles.css" ? CSS : SKINS);
  /** The body of the (last) rule opened by exactly this selector. */
  const ruleBody = (css: string, sel: string) => {
    const at = css.lastIndexOf(`\n${sel} {`);
    if (at === -1) throw new Error(`no rule ${sel}`);
    return css.slice(at, css.indexOf("\n}", at));
  };
  for (const [name, sel] of TEXT_RULES) {
    it(`${sel} in ${name}`, () => {
      const body = ruleBody(sheet(name), sel);
      expect(body).not.toMatch(/color:\s*var\(--accent\)/);
      expect(body).toMatch(/color:\s*var\(--accent-text\)/);
    });
  }

  // The idle tab label. The muted ink is 4.52:1 on the bar — at full strength
  // and not a percent less — so the label may not share the icon's 82% fade.
  it("the idle bottom-nav label is the full muted ink", () => {
    const body = ruleBody(CSS, ".bottom-nav-item:not(.active):not(.bottom-nav-primary) .bottom-nav-label");
    expect(body).toMatch(/color:\s*var\(--md-on-surface-variant\);/);
  });
});

/** The selector a declaration sits under — everything between the brace that
 *  opens its rule and whatever closed the one before (a @media wrapper included). */
function ruleOf(css: string, at: number): string {
  const brace = css.lastIndexOf("{", at);
  const before = Math.max(css.lastIndexOf("}", brace), css.lastIndexOf("{", brace - 1));
  return css.slice(before + 1, brace).trim();
}

/** Every source file under src/, with its path relative to src/. Two scans read
 *  them: the inline font sizes below and the inline tokens at the bottom. */
const walk = (dir: string, out: { file: string; text: string; test: boolean }[]) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) {
      out.push({
        file: full.slice(src.length),
        text: readFileSync(full, "utf8"),
        test: /\.test\.tsx?$/.test(name),
      });
    }
  }
  return out;
};
const src = new URL(".", import.meta.url).pathname;
const files = walk(src, []);

/**
 * Settings → Text size only reaches text sized in rem: it is one
 * `html { font-size: calc(100% * …) }` rule and nothing else. A px font-size is
 * therefore a piece of the app the setting cannot touch — which is how the whole
 * Deep skin, hero home and all, came to ignore it while the classic screens grew.
 *
 * Two carve-outs, both for things that are not text:
 *  • clamp()s with px bounds — sized against the VIEWPORT (fit-the-screen
 *    headlines), not against the reader.
 *  • `.hx-flask` — an ICON, drawn from ::before/::after in em, so its font-size
 *    is its width. It stands in for an item's picture in rows of 26/30px
 *    pictures, and a glyph that grew while they held still would tip those rows
 *    out of line.
 */
describe("the text-size setting", () => {
  for (const [name, css] of [
    ["styles.css", CSS],
    ["skins/skins.css", SKINS],
    ["skins/deep.css", DEEP],
  ] as const) {
    it(`reaches every plain font-size in ${name}`, () => {
      const text = [...css.matchAll(/font-size:\s*[\d.]+px/g)].filter(
        (m) => !ruleOf(css, m.index).includes(".hx-flask"),
      );
      expect(text.map((m) => m[0])).toEqual([]);
    });
  }

  /**
   * The same hole, inline. `style={{ fontSize: 13 }}` is 13px whatever the
   * setting says, and a label or a hint sized that way is one the reader's
   * choice never reaches — the "or" between the sign-in buttons and the
   * recorder's error line both were. Text goes in rem (px/16); what stays in px
   * is a glyph whose font-size is its width, or the 16px that keeps iOS from
   * zooming an input, and there is none of either in these folders.
   */
  const inlinePx = (dir: string) =>
    files
      .filter((f) => !f.test && f.file.startsWith(dir))
      .flatMap((f) => [...f.text.matchAll(/fontSize:\s*\d/g)].map(() => f.file));
  it("reaches every inline fontSize in this section's components", () => {
    for (const dir of ["ui/", "onboarding/", "skins/", "components/", "notifications/"]) {
      expect(inlinePx(dir)).toEqual([]);
    }
  });
});

/**
 * The type scale. Every text size in the three sheets is one of the nine
 * `--text-*` steps declared in styles.css — the app had drifted to 111 distinct
 * sizes, a hair apart, and a screen built from 0.82rem next to 0.85rem next to
 * 0.86rem reads as clutter even when nobody can say why. What may stay off the
 * scale: a viewport-fitted clamp(), a size relative to its parent (em / %), the
 * root text-size rule, the customize rail's own px variable, and the px glyphs
 * the test above already allows.
 */
describe("the type scale", () => {
  const STEPS = ["micro", "caption", "footnote", "body", "callout", "title3", "title2", "title1", "display"];
  it("declares every step once, in rem", () => {
    for (const s of STEPS) {
      expect(CSS.match(new RegExp(`--text-${s}:\\s*[\\d.]+rem;`, "g"))?.length).toBe(1);
    }
  });
  for (const [name, css] of [
    ["styles.css", CSS],
    ["skins/skins.css", SKINS],
    ["skins/deep.css", DEEP],
  ] as const) {
    it(`keeps every font-size in ${name} on the scale`, () => {
      const off = [...css.matchAll(/font-size:\s*([^;}\n]+)/g)]
        .map((m) => m[1].trim())
        .filter(
          (v) =>
            !new RegExp(`^var\\(--text-(${STEPS.join("|")})\\)$`).test(v) &&
            !/^clamp\(/.test(v) &&
            !/^[\d.]+(em|%)$/.test(v) &&
            !/^(inherit|calc\(100% \* min\(var\(--text-scale)/.test(v) &&
            !/var\(--cust-text/.test(v) &&
            !/^calc\(1\.1rem \+ \(var\(--n\)/.test(v) &&
            !/^[\d.]+px$/.test(v),
        );
      expect(off).toEqual([]);
    });
  }
});

/**
 * Corners and spacing. Corners come from the --shape-* scale (xs/s/m/l/xl/full;
 * The Deep scales the same names up); spacing sits on a 4px grid. Before this,
 * 55 corner values and ~650 off-grid gaps and paddings (6, 10, 14, 18…) made
 * neighbouring cards and rows disagree by a pixel or two everywhere.
 *
 * Out of scope on purpose: drawn shapes (multi-value or % corners), circles,
 * hairline rounding ≤3px, em / calc math, and rules whose spacing is measured or
 * mirrored by code or art — the score reader, OMR, page turning, the live stage,
 * the Hatchery and Inky, the app shell and tab bar, form-control centring.
 */
describe("corners and spacing", () => {
  const GEOMETRY = ["score", "sheet", "reader", "flip", "page-", "pages", "stage", "omr", "scan", "organizer",
    "pdf", "osmd", "staff", "notation", "turn", "marks", "annot", "pen-", "eraser", "lasso", "hx", "inky", "den-",
    "egg", "cer-", "app-shell", "bottom-nav", "boot", "fs-", "fullscreen", "immersive", "cursor", "perform",
    "needle", "dial", "gauge", "pendulum", "hatch", "gate", "waveform", "spectro", "heatmap", "timeline-track",
    "range", "thumb", "track"];
  const rules = (css: string) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      sel: m[1].replace(/[\s\S]*\*\//, "").replace(/\s+/g, " ").trim().toLowerCase(),
      body: m[2],
    }));
  for (const [name, css] of [
    ["styles.css", CSS],
    ["skins/skins.css", SKINS],
    ["skins/deep.css", DEEP],
  ] as const) {
    it(`keeps every single-value corner in ${name} on the --shape-* scale`, () => {
      const off = rules(css).flatMap(({ sel, body }) =>
        [...body.matchAll(/border-radius:\s*([^;}]+)/g)]
          .map((m) => m[1].trim())
          .filter((v) => /^[\d.]+px$/.test(v) && parseFloat(v) > 3)
          .map((v) => `${sel} → ${v}`),
      );
      expect(off).toEqual([]);
    });
    it(`keeps spacing in ${name} on the 4px grid`, () => {
      const prop = /(?:padding|margin)(?:-[a-z-]+)?\s*:\s*([^;}]+)|(?:row-|column-)?gap\s*:\s*([^;}]+)/g;
      const off = rules(css)
        .filter(({ sel }) => !sel.startsWith("@") && !GEOMETRY.some((k) => sel.includes(k)))
        .flatMap(({ sel, body }) =>
          [...body.matchAll(prop)]
            .map((m) => (m[1] ?? m[2]).trim())
            .filter((v) => !(v.startsWith("calc(") && !v.includes("env(")))
            .flatMap((v) => [...v.matchAll(/-?([\d.]+)(px|rem)\b/g)])
            .map((t) => (t[2] === "rem" ? parseFloat(t[1]) * 16 : parseFloat(t[1])))
            .filter((px) => px >= 3.75 && Math.abs(px / 4 - Math.round(px / 4)) > 1e-6)
            .map((px) => `${sel} → ${px}px`),
        );
      expect(off).toEqual([]);
    });
  }
});

/**
 * A token that nothing declares.
 *
 * `var(--x)` with no fallback and no declaration anywhere is not an error the
 * build, the linter or the browser will raise: the property simply computes to
 * nothing, and the element paints as if the line were missing. That is how the
 * library's drag pill shipped with a transparent background and inherited
 * colour — it asked for Material's inverse pair, which this app had never
 * defined. Declarations are gathered from all three sheets and from the
 * components, which set the per-item tokens (`--i`, `--hx-color`, …) inline.
 */
describe("every token a stylesheet asks for", () => {
  const sheets = [CSS, SKINS, DEEP].join("\n");
  const declared = new Set([...sheets.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  // A test quoting a name is not a component declaring one — leave tests out, or a
  // comment in this file naming a dead token would vouch for it.
  const components = files.filter((f) => !f.test).map((f) => f.text).join("\n");
  for (const m of components.matchAll(/["'`](--[\w-]+)["'`:]/g)) declared.add(m[1]);

  it("is declared somewhere", () => {
    const orphans = new Set<string>();
    for (const m of sheets.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
      if (!declared.has(m[1])) orphans.add(m[1]);
    }
    expect([...orphans]).toEqual([]);
  });

  // The same hole, inline. A `style={{ … }}` in a component is a stylesheet the
  // scan above never reads, and it is where the community feed's post menu asked
  // for Material's outline-variant token under Material's own name (md-sys-color),
  // not this app's, and drew with no border and, its fallback being just as dead,
  // no background.
  // Only a bare `var(--x)` is held to this: one with a literal fallback still
  // paints, so that is a colour choice, not a hole. A NESTED fallback is bare on
  // the inside, which is exactly the case that shipped.
  it("is declared when a component asks for it with no fallback", () => {
    const orphans: string[] = [];
    for (const { file, text, test } of files) {
      if (test) continue; // a test quoting a dead name is not a component drawing with one
      for (const m of text.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
        if (!declared.has(m[1])) orphans.push(`${m[1]} ← ${file}`);
      }
    }
    expect(orphans).toEqual([]);
  });
});
