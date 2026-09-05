/**
 * Which string the DOM translator treats as its source. Covered as a pure
 * function: the translator itself walks a live DOM and these tests run in
 * vitest's Node environment.
 */
import { describe, expect, it } from "vitest";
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
