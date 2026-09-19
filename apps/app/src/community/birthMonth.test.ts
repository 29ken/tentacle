// The month picker's labels come from Intl, not the dictionaries, so the thing to
// pin is that every locale the app ships gets twelve DISTINCT names in its own
// script, January first, and that the value going back to the server is 1–12.
import { describe, expect, it } from "vitest";

import { LOCALES } from "../i18n.ts";
import { BIRTH_MONTHS, monthLabels, parseBirthMonth } from "./birthMonth.ts";

describe("monthLabels", () => {
  for (const { code } of LOCALES) {
    it(`gives ${code} twelve distinct months, January first`, () => {
      const labels = monthLabels(code);
      expect(labels.map(([m]) => m)).toEqual([...BIRTH_MONTHS]);
      expect(new Set(labels.map(([, l]) => l)).size).toBe(12);
    });
  }

  it("is in the locale's own language", () => {
    expect(monthLabels("en")[0][1]).toBe("January");
    expect(monthLabels("fr")[0][1]).toBe("janvier");
    expect(monthLabels("ko")[11][1]).toBe("12월");
    expect(monthLabels("ja")[2][1]).toBe("3月");
  });

  it("falls back to English for a locale Intl rejects", () => {
    expect(monthLabels("not-a-locale-!!")[0][1]).toBe("January");
  });
});

describe("parseBirthMonth", () => {
  it("accepts 1–12 and nothing else", () => {
    expect(parseBirthMonth("1")).toBe(1);
    expect(parseBirthMonth("12")).toBe(12);
    expect(parseBirthMonth("")).toBeNull();
    expect(parseBirthMonth("0")).toBeNull();
    expect(parseBirthMonth("13")).toBeNull();
    expect(parseBirthMonth("6.5")).toBeNull();
    expect(parseBirthMonth("June")).toBeNull();
  });
});
