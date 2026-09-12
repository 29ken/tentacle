/**
 * The per-locale dictionaries must keep up with the JSX.
 *
 * i18n-dict/<locale>.ts is an exact-match table keyed by the English string the
 * DOM translator finds in a rendered text node or a text-bearing attribute. Add a
 * screen and its strings simply do not appear in it — nothing imports the
 * dictionary from the screen, so nothing breaks, and the screen quietly stays
 * English in all nine languages. That is how the eight dictionaries came to be
 * hundreds of strings behind the app.
 *
 * So: parse every .tsx under src/, collect the strings the translator will look
 * up, and require every locale to have an entry. The rule is deliberately narrow
 * — only literals written directly in JSX, which is where the translator's
 * exact-match lookup is guaranteed to land. Strings assembled at runtime, and the
 * label tables in plain .ts modules, are not checked here; a dictionary entry for
 * one of those is welcome but not enforced, which is why this file never flags an
 * entry that no longer appears in the source.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import de from "./i18n-dict/de.ts";
import es from "./i18n-dict/es.ts";
import fr from "./i18n-dict/fr.ts";
import it_ from "./i18n-dict/it.ts";
import ja from "./i18n-dict/ja.ts";
import ko from "./i18n-dict/ko.ts";
import ru from "./i18n-dict/ru.ts";
import zh from "./i18n-dict/zh.ts";

const DICTS: Record<string, Record<string, string>> = { de, es, fr, it: it_, ja, ko, ru, zh };

/**
 * Stays English on purpose, so it needs no entry.
 *
 * Units and note names must not be translated at all (i18n.ts leans on exactly
 * that: "A4" and "Hz" are never keys, so a tuner readout passes through). The
 * rest are glyph button labels, brand names, sample data, and a scale query the
 * parser only accepts in English. Adding a string here is a decision that it
 * reads the same in every language — not a way to skip translating it.
 */
const KEEP_ENGLISH = new Set([
  // NOTE: the account-deletion confirmation token ("DELETE") is NOT listed here.
  // It is typed by the user and compared literally, so translating it made account
  // deletion impossible in all eight non-English locales — the prompt asked for 削除
  // and the gate still wanted DELETE. It is now marked `translate="no"` at the call
  // site in settings/SettingsView.tsx, which takes it out of this scan entirely.
  // If those markers are ever removed, this test will demand a dictionary entry for
  // it again — and that is the moment to remember why it must not have one.
  "A4",
  "A=",
  "(m",
  "BPM",
  "BPM ·",
  "bpm",
  "Hz",
  "d",
  "h",
  "hr",
  "i",
  "m",
  "min",
  "ms",
  "mm.",
  "p.",
  "dB over gate) ·",
  "s · level",
  "poco rit.",
  "g harmonic minor 2 oct",
  "python -m app.library.ingest",
  "python -m app.library.ingest_thesession",
  "Tentacle",
  "Inky",
  "Anna K",
  "Sonata No. 1",
]);

/** Attributes the translator rewrites (ATTRS in i18n.ts). */
const ATTRS = new Set(["placeholder", "title", "aria-label", "alt"]);

/** Elements whose text the translator skips (`skip` in i18n.ts). */
const SKIP_TAGS = new Set(["script", "style", "textarea", "noscript"]);

/**
 * The entities React decodes before the text ever reaches a text node. Only the
 * ones the app actually writes; an unknown entity is left alone, which at worst
 * asks for an entry nobody needs.
 */
const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  times: "×",
  middot: "·",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  deg: "°",
  bull: "•",
  plusmn: "±",
  laquo: "«",
  raquo: "»",
};

function decode(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ent: string) => {
    if (ent[0] === "#") {
      const hex = ent[1] === "x" || ent[1] === "X";
      return String.fromCodePoint(parseInt(hex ? ent.slice(2) : ent.slice(1), hex ? 16 : 10));
    }
    return Object.hasOwn(ENTITIES, ent) ? ENTITIES[ent] : whole;
  });
}

/** Exactly what doText/doAttrs look up: entities resolved, whitespace collapsed. */
function key(raw: string): string {
  return decode(raw).replace(/\s+/g, " ").trim();
}

/** Skipped by the translator, so not required in the dictionaries. */
function translatable(k: string): boolean {
  return k !== "" && /[A-Za-z]/.test(k);
}

/** Every .tsx under src/, tests excluded. */
function screens(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "i18n-dict") screens(path, out);
    } else if ((name.endsWith(".tsx") || name.endsWith(".ts")) && !name.includes(".test.")) {
      // .ts too: a label table in a plain module calls tf() as well, and that call
      // is the only thing the visitor can find there (no JSX in a .ts file).
      out.push(path);
    }
  }
  return out;
}

/** True inside <svg>, <script>, a contentEditable, or an opted-out subtree. */
function inSkippedSubtree(node: ts.Node, src: ts.SourceFile): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    const opening = ts.isJsxElement(n)
      ? n.openingElement
      : ts.isJsxSelfClosingElement(n)
        ? n
        : undefined;
    if (!opening) continue;
    const tag = opening.tagName.getText(src);
    if (tag === "svg" || SKIP_TAGS.has(tag)) return true;
    for (const attr of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attr)) continue;
      const name = attr.name.getText(src);
      const init = attr.initializer;
      const value = init && ts.isStringLiteral(init) ? init.text : "";
      if (name === "translate" && value === "no") return true;
      if (name === "className" && value.split(/\s+/).includes("notranslate")) return true;
      if (name === "contentEditable") return true;
    }
  }
  return false;
}

/** Every string the DOM translator is guaranteed to look up, with where it came from. */
function rendered(): Map<string, string[]> {
  const root = new URL(".", import.meta.url).pathname;
  const found = new Map<string, string[]>();
  const add = (raw: string, file: string, node: ts.Node, src: ts.SourceFile) => {
    const k = key(raw);
    if (!translatable(k)) return;
    const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
    const where = `${file.slice(root.length)}:${line}`;
    const seen = found.get(k);
    if (seen) seen.push(where);
    else found.set(k, [where]);
  };
  for (const file of screens(root)) {
    const src = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node)) {
        if (!inSkippedSubtree(node, src)) add(node.text, file, node, src);
      } else if (ts.isJsxAttribute(node) && ATTRS.has(node.name.getText(src))) {
        const init = node.initializer;
        const lit =
          init && ts.isStringLiteral(init)
            ? init
            : init && ts.isJsxExpression(init) && init.expression && ts.isStringLiteral(init.expression)
              ? init.expression
              : undefined;
        if (lit && !inSkippedSubtree(node, src)) add(lit.text, file, node, src);
      } else if (
        ts.isJsxExpression(node) &&
        node.parent &&
        (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
      ) {
        // {"a literal"} as a child renders as its own text node.
        const e = node.expression;
        if (e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))) {
          if (!inSkippedSubtree(node, src)) add(e.text, file, node, src);
        }
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "tf" &&
        node.arguments.length >= 1
      ) {
        // tf("Delete {name}", …) — the TEMPLATE is the key (i18n.ts). Both the module
        // function and the `const tf = useTf()` binding are called `tf` on purpose.
        const a = node.arguments[0];
        if (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) {
          add(a.text, file, node, src);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
  }
  return found;
}

describe("locale dictionaries cover the JSX", () => {
  const found = rendered();
  const strings = [...found].filter(([k]) => !KEEP_ENGLISH.has(k));

  it("finds the strings to check", () => {
    // A parser or path change that quietly stopped finding anything would make
    // every assertion below pass on an empty set.
    expect(strings.length).toBeGreaterThan(1000);
  });

  for (const locale of Object.keys(DICTS)) {
    it(`${locale} has an entry for every string rendered in JSX`, () => {
      const dict = DICTS[locale];
      const missing = strings
        .filter(([k]) => !Object.hasOwn(dict, k))
        .map(([k, where]) => `${JSON.stringify(k)} (${where[0]})`);
      // Translate the string in all eight dictionaries, or — if it genuinely
      // reads the same in every language — add it to KEEP_ENGLISH above.
      expect(missing).toEqual([]);
    });
  }

  it("keeps the same key set in every locale", () => {
    // They are generated together and drift together; a one-locale edit is a bug.
    const [first, ...rest] = Object.keys(DICTS);
    const expected = Object.keys(DICTS[first]).sort();
    for (const locale of rest) {
      expect({ locale, keys: Object.keys(DICTS[locale]).sort() }).toEqual({ locale, keys: expected });
    }
  });

  it("never keeps a string English by simply leaving it out", () => {
    // KEEP_ENGLISH is the opt-out, and it only means anything if the strings on
    // it are actually still rendered somewhere.
    expect([...KEEP_ENGLISH].filter((k) => !found.has(k))).toEqual([]);
  });

  it("keeps every {placeholder} of a template in every translation", () => {
    // A translation that drops "{name}" renders "Delete" with nothing to delete;
    // one that invents a placeholder renders it literally. Reordering is fine —
    // that is the point of a template.
    const holes = (t: string) => [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const bad: string[] = [];
    for (const [k] of strings) {
      const want = holes(k);
      if (!want.length) continue;
      for (const locale of Object.keys(DICTS)) {
        const v = DICTS[locale][k];
        if (v !== undefined && JSON.stringify(holes(v)) !== JSON.stringify(want)) {
          bad.push(`${locale}: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
