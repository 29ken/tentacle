/**
 * Settings → Text size reaches every label and hint in the live stage.
 *
 * The setting scales the root font size, so text sized in rem follows it and
 * text sized in px does not — and an inline numeric `fontSize` is px. The
 * hints under the headphones and latency rows, the on-silent notice and the
 * small "Re-check" / "Calibrate latency" / clear buttons all read as text the
 * player has to make out, so they are rem.
 *
 * Two things stay px on purpose, and only these two: the ✕ glyphs in
 * `panelCloseStyle` (StageControls) and `barBtnStyle` (PerformStage). Each
 * fills a fixed circle — 30px and a 44px tap target — where the font-size is
 * the glyph's width, not a reading size; scaled with the text they would crowd
 * or float in their circles while the box around them held still. A 16px iOS
 * zoom guard on an input would be the other exception; the stage has none.
 *
 * Read out of the source so a hint added later with `fontSize: 12` is what
 * fails, not a constant somebody remembered to update. The allowance is keyed
 * to the style object's NAME, so the line can move but a new px glyph has to
 * be added here with its reason.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HERE = new URL("./", import.meta.url);

/** Style objects whose only text is a glyph sized to a fixed box. */
const GLYPH_STYLES: Record<string, string[]> = {
  "StageControls.tsx": ["panelCloseStyle"],
  "PerformStage.tsx": ["barBtnStyle"],
};

/**
 * Every bare-px `fontSize` in a file, tagged with the `const xStyle: CSSProperties`
 * declaration it sits inside (or null when it is inline JSX).
 */
export function pxFontSizes(src: string): { line: number; text: string; inStyle: string | null }[] {
  const out: { line: number; text: string; inStyle: string | null }[] = [];
  let open: string | null = null;
  src.split("\n").forEach((line, i) => {
    const decl = /^const (\w+): CSSProperties = \{/.exec(line);
    if (decl) open = decl[1];
    if (/fontSize:\s*\d/.test(line)) out.push({ line: i + 1, text: line.trim(), inStyle: open });
    if (/^\};/.test(line)) open = null;
  });
  return out;
}

describe("live stage text sizes", () => {
  it("sizes labels and hints in rem, keeping px only for the two boxed glyphs", () => {
    const offenders: string[] = [];
    for (const name of readdirSync(HERE)) {
      if (!name.endsWith(".tsx")) continue;
      const src = readFileSync(new URL(name, HERE), "utf8");
      for (const hit of pxFontSizes(src)) {
        if (hit.inStyle && GLYPH_STYLES[name]?.includes(hit.inStyle)) continue;
        offenders.push(`${name}:${hit.line}: ${hit.text}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("still sees the two glyph sites it allows, so the allowance is not dead", () => {
    for (const [name, styles] of Object.entries(GLYPH_STYLES)) {
      const src = readFileSync(new URL(name, HERE), "utf8");
      const seen = pxFontSizes(src).map((h) => h.inStyle);
      for (const style of styles) expect(seen, `${name} ${style}`).toContain(style);
    }
  });
});
