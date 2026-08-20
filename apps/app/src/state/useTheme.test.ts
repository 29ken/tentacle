import { describe, expect, it } from "vitest";
import {
  resolveTheme,
  TEXT_SCALE_MAX,
  TEXT_SCALE_MIN,
  useTheme,
  widgetSkinFor,
} from "./useTheme.ts";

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

describe("widgetSkinFor", () => {
  it("follows the app's skin on auto", () => {
    expect(widgetSkinFor("auto", "deep")).toBe("deep");
    expect(widgetSkinFor("auto", "nocturne")).toBe("nocturne");
    expect(widgetSkinFor("auto", "classic")).toBe("classic");
  });

  it("pins the widget's own look regardless of the app's skin", () => {
    expect(widgetSkinFor("classic", "deep")).toBe("classic");
    expect(widgetSkinFor("deep", "classic")).toBe("deep");
    expect(widgetSkinFor("deep", "atelier")).toBe("deep");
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

  it("tracks the UI skin independently of mode", () => {
    // (DOM effects — html[data-skin] — are guarded out in this node env.)
    expect(useTheme.getState().skin).toBe("classic"); // default — the shipped UI
    const mode = useTheme.getState().mode;
    useTheme.getState().setSkin("deep");
    expect(useTheme.getState().skin).toBe("deep");
    expect(useTheme.getState().mode).toBe(mode); // mode untouched
    useTheme.getState().setSkin("classic"); // reset for other tests
    expect(useTheme.getState().skin).toBe("classic");
  });

  it("keeps the widget's look on its own axis", () => {
    expect(useTheme.getState().widgetStyle).toBe("auto"); // default — follow the app
    useTheme.getState().setWidgetStyle("classic");
    expect(useTheme.getState().widgetStyle).toBe("classic");
    // Pinning the widget leaves the app's own skin alone, and vice versa.
    useTheme.getState().setSkin("deep");
    expect(useTheme.getState().widgetStyle).toBe("classic");
    expect(useTheme.getState().skin).toBe("deep");
    useTheme.getState().setSkin("classic");
    useTheme.getState().setWidgetStyle("auto");
  });

  it("clamps and persists the accessibility text scale", () => {
    expect(useTheme.getState().textScale).toBe(1); // default
    useTheme.getState().setTextScale(1.3);
    expect(useTheme.getState().textScale).toBe(1.3);
    useTheme.getState().setTextScale(99); // clamps to the max
    expect(useTheme.getState().textScale).toBe(TEXT_SCALE_MAX);
    useTheme.getState().setTextScale(0.1); // clamps to the min
    expect(useTheme.getState().textScale).toBe(TEXT_SCALE_MIN);
    useTheme.getState().setTextScale(1); // reset for other tests
  });
});
