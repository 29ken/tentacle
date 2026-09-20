import { describe, expect, it } from "vitest";
import { optionClass } from "./pickerOptions.ts";

describe("optionClass", () => {
  it("adds the -active spelling the picker CSS keys on, only when chosen", () => {
    expect(optionClass("skin-option", true)).toBe("skin-option skin-option-active");
    expect(optionClass("lay-option", true)).toBe("lay-option lay-option-active");
  });

  it("is the bare base otherwise — no trailing space, no active class", () => {
    expect(optionClass("skin-option", false)).toBe("skin-option");
    expect(optionClass("lay-option", false)).toBe("lay-option");
  });
});
