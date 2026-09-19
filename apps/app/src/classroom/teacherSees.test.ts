// The disclosure is a .ts constant rendered from two screens, so the JSX scan
// in i18nDict.test.ts never sees it: a locale that lacks the entry would show
// English to exactly the students the sentence exists to inform. Prove every
// dictionary carries it, and that it is a real translation rather than a copy.
import { describe, expect, it } from "vitest";

import de from "../i18n-dict/de.ts";
import es from "../i18n-dict/es.ts";
import fr from "../i18n-dict/fr.ts";
import it_ from "../i18n-dict/it.ts";
import ja from "../i18n-dict/ja.ts";
import ko from "../i18n-dict/ko.ts";
import ru from "../i18n-dict/ru.ts";
import zh from "../i18n-dict/zh.ts";
import { TEACHER_SEES_PRACTICE } from "./teacherSees.ts";

const DICTS: Record<string, Record<string, string>> = { de, es, fr, it: it_, ja, ko, ru, zh };

describe("TEACHER_SEES_PRACTICE", () => {
  it("names the daily minutes the roster shows", () => {
    expect(TEACHER_SEES_PRACTICE).toMatch(/how many minutes you practise each day/);
  });

  for (const [locale, dict] of Object.entries(DICTS)) {
    it(`is translated in ${locale}`, () => {
      const entry = dict[TEACHER_SEES_PRACTICE];
      expect(entry, `${locale} has no entry for the disclosure`).toBeTruthy();
      expect(entry).not.toBe(TEACHER_SEES_PRACTICE);
    });
  }
});
