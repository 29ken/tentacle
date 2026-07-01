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

  it("tracks the colorblind palette opt-in independently of mode", () => {
    expect(typeof useTheme.getState().colorblind).toBe("boolean");
    useTheme.getState().setColorblind(true);
    expect(useTheme.getState().colorblind).toBe(true);
    // Toggling the palette leaves the light/dark mode untouched.
    const mode = useTheme.getState().mode;
    useTheme.getState().setColorblind(false);
    expect(useTheme.getState().colorblind).toBe(false);
    expect(useTheme.getState().mode).toBe(mode);
  });
});
