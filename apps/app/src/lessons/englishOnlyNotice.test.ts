/**
 * The lesson-recording notice is legal text held in English in every locale until
 * reviewed copy exists; a non-English reader is told so in their own language,
 * above it. The decision is a pure function; its wiring into the notice (both
 * consent sites render the same ProcessingNotice) is pinned by scanning the view,
 * since there is no component harness here.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { needsEnglishOnlyNote } from "./englishOnlyNotice.ts";

const VIEW = readFileSync(new URL("./LessonsView.tsx", import.meta.url), "utf8");

describe("needsEnglishOnlyNote", () => {
  it("is quiet for an English reader, who is reading the notice in their language", () => {
    expect(needsEnglishOnlyNote("en")).toBe(false);
  });

  it("speaks up for every other locale", () => {
    for (const l of ["ko", "ja", "zh", "de", "es", "fr", "it", "ru"]) {
      expect(needsEnglishOnlyNote(l)).toBe(true);
    }
  });
});

describe("the notice", () => {
  it("renders the line above the English, on the live locale", () => {
    // Inside ProcessingNotice, before its heading — so both consent sites get it —
    // and from a subscription, so a language change under an open screen is seen.
    expect(VIEW).toMatch(
      /function ProcessingNotice\(\) \{[\s\S]*?const locale = useLocale\(\(s\) => s\.locale\);[\s\S]*?\{needsEnglishOnlyNote\(locale\) && \([\s\S]*?This notice is currently available in English only\.[\s\S]*?Where this recording goes/,
    );
  });
});
