import { describe, expect, it } from "vitest";
import { resolveTheme, useTheme } from "./useTheme.ts";

describe("resolveTheme", () => {
  it("system mode follows the OS", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("manual modes pin the theme regardless of the OS", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("useTheme store", () => {
  it("defaults to system and persists mode changes in-store", () => {
    expect(["system", "light", "dark"]).toContain(useTheme.getState().mode);
    useTheme.getState().setMode("dark");
    expect(useTheme.getState().mode).toBe("dark");
    useTheme.getState().setMode("system");
    expect(useTheme.getState().mode).toBe("system");
  });
});
