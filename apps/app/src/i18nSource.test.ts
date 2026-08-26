/**
 * Which string the DOM translator treats as its source. Covered as a pure
 * function: the translator itself walks a live DOM and these tests run in
 * vitest's Node environment.
 */
import { describe, expect, it } from "vitest";
import { sourceText } from "./i18n.ts";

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
