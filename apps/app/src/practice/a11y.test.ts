/**
 * The practice screens do not write a radio or a radiogroup by hand.
 *
 * The role is a promise a screen reader relays: "radio button, 1 of 24" tells
 * the user the arrow keys walk the group and Tab leaves it. The goal wheel used
 * to spell the role out on its own buttons and answer Up/Down itself — half the
 * pattern, with Home/End and the wrap missing — and a control that keeps half a
 * promise reads as broken, not as plain. ui/Segmented.tsx keeps the whole of it
 * once, for every site; this counts, out of the source, that the wheel stays on
 * it. The app-wide guard (ui/a11y.test.ts) only holds a ceiling on the rest of
 * the app, so a hand-rolled group creeping back into this section would pass
 * there — it fails here.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = fileURLToPath(new URL(".", import.meta.url));

function sources(dir = HERE, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) sources(path, out);
    else if (e.name.endsWith(".tsx") && !e.name.includes(".test.")) out.push(path);
  }
  return out;
}

/** JSX tags are written across several lines; the scan wants each whole. */
const flat = (src: string) => src.replace(/\s*\n\s*/g, " ");

/** Files where a DOM element (a lowercase tag) carries one of the group roles or
 *  the item role itself. `<Segmented role="tablist">` is the component being
 *  asked for the pattern, which is the fix, so only lowercase tags count. */
function handRolled(): string[] {
  return sources()
    .filter((path) =>
      /<[a-z][\w-]*\s[^<>]*role=\{?["'](radio|radiogroup|tab|tablist)["']\}?/.test(flat(readFileSync(path, "utf8"))),
    )
    .map((p) => p.slice(HERE.length));
}

describe("every radiogroup in practice/ answers the arrow keys", () => {
  it("because none is written by hand", () => {
    expect(handRolled()).toEqual([]);
  });
});
