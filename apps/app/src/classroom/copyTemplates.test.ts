/**
 * A line of copy with a value in it must go through tf(), not a template literal.
 *
 * The DOM translator matches a rendered string by its exact English text, so
 * `Taught by ${name}` or `Due ${date}` is a text node no dictionary can ever
 * hit — it ships in English inside an otherwise translated class page, and
 * nothing fails: the exact-match dictionary test only sees literals written
 * directly in JSX, and a template is not one. That is how a Korean student's
 * gradebook came to read "Due 2026-09-20 · turned in late" between translated
 * headings. tf("Due {date}", { date }) looks the TEMPLATE up and fills it, and
 * the dictionary test then demands an entry for it.
 *
 * The guard is a scan of the source, like community/UserText: the defect is a
 * shape at a render site, and any card that learns to show a number can grow
 * one again. A template whose fixed text is not prose — a cache key, a CSS
 * value, `${n}×`, a `source:id` pair — is left alone; the rule is a word next
 * to a space, which is what a sentence has and a key does not.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as ts from "typescript";

const DIR = fileURLToPath(new URL(".", import.meta.url));

/** Fixed text that reads as words, not as a key: a run of letters beside a space. */
const PROSE = /[A-Za-z]{2,}\s|\s[A-Za-z]{2,}/;

/** The templates in a file whose fixed text is prose, as "line: text". */
export function proseTemplates(source: string, fileName = "x.tsx"): string[] {
  const src = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTemplateExpression(node)) {
      const fixed = node.head.text + node.templateSpans.map((s) => s.literal.text).join(" ");
      if (PROSE.test(fixed)) {
        const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
        found.push(`${line}: ${fixed.trim()}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

describe("class-surface copy with a value in it", () => {
  it("is built through tf(), never a template literal", () => {
    const bare: string[] = [];
    for (const name of readdirSync(DIR)) {
      if (!name.endsWith(".tsx") || name.includes(".test.")) continue;
      for (const hit of proseTemplates(readFileSync(join(DIR, name), "utf8"), name)) {
        bare.push(`${name}:${hit}`);
      }
    }
    expect(bare).toEqual([]);
  });

  it("would catch the shape it is looking for, and only that", () => {
    // Worth having only if it fails on a sentence and stays quiet on a key.
    expect(proseTemplates("const a = <p>{`Taught by ${x}`}</p>;")).toEqual(["1: Taught by"]);
    expect(proseTemplates("const b = `Due ${d}`;")).toEqual(["1: Due"]);
    expect(proseTemplates("const c = `community:class:${id}:work`;")).toEqual([]);
    expect(proseTemplates("const d = `${n}×`;")).toEqual([]);
    expect(proseTemplates("const e = { height: `${h}%` };")).toEqual([]);
  });
});
