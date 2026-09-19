/**
 * The reader chrome's text follows the text-size setting.
 *
 * styles.css sets the root font-size from `--text-scale`, so anything in rem follows the
 * player's choice and anything in px ignores it — and the reader's bars, menus, sheets and
 * tool windows were written as inline `fontSize: 13` numbers, so the one screen a player
 * spends the lesson reading was the one the setting never reached. The labels, hints and
 * button words are rem now. What stays px is a decision, per site: an icon slot (the SVG
 * glyphs size themselves in px, and scaling the slot tips the row out of line), an input
 * (16px is the iOS zoom guard; a control is not a label), or a count sat inside an icon slot.
 *
 * So the rule is not "no px" — it is "no UNEXPLAINED px": a numeric fontSize in this folder
 * has to say why on its own line or the one above it, with "px" in the comment. A new label
 * written as `fontSize: 13` fails here until it is either rem or an explicit exception, which
 * is the whole point: the setting reaching the reader must not erode one style const at a time.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = new URL(".", import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** A comment that owns the decision: "px" somewhere in a comment on this line or the last. */
const explained = (line: string, previous: string): boolean =>
  /(?:\/\/|\/\*)[^\n]*px\b/.test(line) || /(?:\/\/|\/\*)[^\n]*px\b/.test(previous);

describe("numeric fontSize in the library's reader chrome", () => {
  it("is either rem or an explained px exception", () => {
    const unexplained: string[] = [];
    for (const file of walk(HERE)) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!/fontSize:\s*\d/.test(line)) return;
        if (explained(line, lines[i - 1] ?? "")) return;
        unexplained.push(`${file.slice(HERE.length)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(unexplained).toEqual([]);
  });

  it("sits AT the zoom guard when it cites it: 16, never below", () => {
    // The guard is a threshold, not a category. iOS zooms the page on focus for any form
    // control under 16px, so a 13px select or a 14px input "kept px for the zoom guard"
    // gets the zoom AND misses the setting — the comment cites a protection the value
    // does not provide. A control that must be smaller than 16px is not an exception
    // here; it is rem, and it zooms.
    const below: string[] = [];
    for (const file of walk(HERE)) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        const m = /fontSize:\s*(\d+)/.exec(line);
        if (!m || !/zoom/i.test(`${lines[i - 1] ?? ""}\n${line}`)) return;
        if (Number(m[1]) < 16) below.push(`${file.slice(HERE.length)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(below).toEqual([]);
  });

  it("still lets the chrome's text scale: the menu label is rem", () => {
    // One canary from the shared menu module, so a wholesale revert to px reads as a
    // failure with a name rather than a list of sixty lines.
    const menu = readFileSync(join(HERE, "reader/readerMenu.tsx"), "utf8");
    expect(menu).toMatch(/menuLabelStyle: CSSProperties = \{\s*fontSize: "[\d.]+rem"/);
  });
});
