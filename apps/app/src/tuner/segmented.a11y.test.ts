/**
 * Every segmented control tells a screen reader which segment is chosen.
 *
 * The `segment-active` class is the only thing that draws the choice, and a
 * class is silent: VoiceOver reads "Tune, button / Tone, button / Drone,
 * button" with no way to tell which one is on, and after a tap the player can
 * only infer the switch worked from the content changing underneath. The
 * tuner's two strips were the last without a role on the strip and a pressed
 * or checked state on each segment — they were never tab widgets, so the pass
 * that converted the tab widgets never saw them. There is no DOM renderer in
 * this suite, so the rule is held at the source, over every `segmented` strip
 * under this directory. (The scan is one path from covering the whole app; it
 * stops at the tuner so this section's checks do not hinge on another's.)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = __dirname;

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsxFiles(p));
    else if (name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

/** Each `<div className="segmented …"` strip: its opening tag and its body. */
function strips(src: string): { tag: string; body: string }[] {
  const found: { tag: string; body: string }[] = [];
  const re = /<div\s+className="segmented[^"]*"/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const tagEnd = src.indexOf(">", m.index);
    const tag = src.slice(m.index, tagEnd + 1);
    // Segments are the strip's direct children; the body runs to the strip's
    // own closing tag, tracking nested divs so a strip holding one is not cut
    // short.
    let depth = 1;
    let i = tagEnd + 1;
    const step = /<div\b|<\/div>/g;
    step.lastIndex = i;
    for (let s = step.exec(src); s; s = step.exec(src)) {
      depth += s[0] === "<\/div>" ? -1 : 1;
      if (depth === 0) {
        i = s.index;
        break;
      }
    }
    found.push({ tag, body: src.slice(tagEnd + 1, i) });
  }
  return found;
}

describe("segmented controls", () => {
  it("expose the chosen segment to assistive tech", () => {
    const missing: string[] = [];
    for (const file of tsxFiles(ROOT)) {
      const src = readFileSync(file, "utf8");
      for (const { tag, body } of strips(src)) {
        const line = src.slice(0, src.indexOf(tag)).split("\n").length;
        const where = `tuner/${file.slice(ROOT.length + 1)}:${line}`;
        if (!/\brole=/.test(tag)) missing.push(`${where} — the strip has no role`);
        const buttons = body.match(/<button\b[^>]*>/g) ?? [];
        for (const b of buttons) {
          if (!/aria-pressed=|aria-checked=|aria-selected=|role="radio"|role="tab"/.test(b)) {
            missing.push(`${where} — a segment carries no selected state: ${b.replace(/\s+/g, " ")}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
