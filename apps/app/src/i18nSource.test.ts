/**
 * Which string the DOM translator treats as its source. Covered as a pure
 * function: the translator itself walks a live DOM and these tests run in
 * vitest's Node environment.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { lookup, sourceText } from "./i18n.ts";
import es from "./i18n-dict/es.ts";

describe("sourceText", () => {
  it("uses the DOM value when nothing has been translated yet", () => {
    expect(sourceText("Play", undefined, undefined)).toBe("Play");
  });

  it("uses the cached English while the DOM still holds our translation", () => {
    // A locale change must re-translate from the English source, not from the
    // French already on screen.
    expect(sourceText("Jouer", "Play", "Jouer")).toBe("Play");
  });

  it("yields to React when the DOM no longer holds what we wrote", () => {
    // React mutates the text node in place, so the node we translated now holds
    // a NEW English string. Preferring the cache here is the bug: it re-applied
    // the translation of "Play" and permanently reverted "Pause".
    expect(sourceText("Pause", "Play", "Jouer")).toBe("Pause");
  });

  it("yields when we never recorded a write, even with a cached original", () => {
    expect(sourceText("Pause", "Play", undefined)).toBe("Pause");
  });

  it("keeps working when the translation equals the source", () => {
    // An untranslated locale writes the original back; the node still matches.
    expect(sourceText("Play", "Play", "Play")).toBe("Play");
  });
});

describe("dictionary lookup", () => {
  it("never answers from Object.prototype", () => {
    // Every one of these is reachable as a display name, folder, piece title or
    // class name, and each used to render as native function source.
    for (const k of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) {
      expect(lookup(es, k)).toBe(k);
    }
  });

  it("still answers from a real entry", () => {
    const [key] = Object.keys(es);
    expect(lookup(es, key)).toBe(es[key]);
  });

  it("passes the text through when the dictionary has not landed yet", () => {
    expect(lookup(undefined, "Play")).toBe("Play");
  });
});

/** Every source file under src/, tests excluded. */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name) && !name.includes(".test.")) out.push(path);
  }
  return out;
}

describe("dates and numbers follow the APP language", () => {
  it("no toLocale* call falls back to the device locale", () => {
    // `undefined` (or no argument) is the DEVICE locale, and the standard case
    // is a school iPad provisioned in English with a student who picked their
    // own language in Settings — so the dates and grouped numbers stayed
    // English inside a Japanese screen. appLocale() is the one right answer.
    const bad: string[] = [];
    const root = new URL(".", import.meta.url).pathname;
    for (const path of sources(root)) {
      const src = readFileSync(path, "utf8");
      for (const [line, text] of src.split("\n").entries()) {
        if (/\.toLocale(Date|Time)?String\(\s*(undefined|\))/.test(text)) {
          bad.push(`${path.slice(root.length)}:${line + 1}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
