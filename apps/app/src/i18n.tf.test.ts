import { describe, expect, it } from "vitest";
import { fill, tf, useLocale } from "./i18n.ts";

describe("fill", () => {
  it("substitutes each {name} and leaves an unknown one visible", () => {
    expect(fill("Delete {name}", { name: "Bach" })).toBe("Delete Bach");
    expect(fill("{n} days practised in a row", { n: 12 })).toBe("12 days practised in a row");
    // A placeholder the caller did not supply stays as it is — visible, not silently blank.
    expect(fill("{a} and {b}", { a: "x" })).toBe("x and {b}");
  });

  it("lets a translation reorder placeholders", () => {
    expect(fill("{n}일 연속 연습", { n: 3 })).toBe("3일 연속 연습");
  });

  it("does not treat the value as a template", () => {
    expect(fill("Delete {name}", { name: "{name}" })).toBe("Delete {name}");
  });
});

describe("tf", () => {
  it("fills the English template when the locale is English", () => {
    useLocale.setState({ locale: "en" });
    expect(tf("Tune the {string} string", { string: "A" })).toBe("Tune the A string");
  });

  it("fills the English template while a locale's dictionary has not arrived", () => {
    // The dictionary is fetched lazily; until then the template passes through.
    useLocale.setState({ locale: "ko" });
    expect(tf("Tune the {string} string", { string: "A" })).toBe("Tune the A string");
    useLocale.setState({ locale: "en" });
  });
});
