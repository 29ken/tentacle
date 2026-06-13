import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultZoom } from "./osmdView.ts";

describe("defaultZoom", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("falls back to the desktop zoom when there is no window (SSR/tests)", () => {
    expect(defaultZoom(0.5, 0.35)).toBe(0.5);
  });

  it("uses the desktop zoom on wide viewports", () => {
    vi.stubGlobal("window", { innerWidth: 1024 });
    expect(defaultZoom(0.5, 0.35)).toBe(0.5);
  });

  it("uses the smaller phone zoom on narrow viewports", () => {
    vi.stubGlobal("window", { innerWidth: 390 });
    expect(defaultZoom(0.5, 0.35)).toBe(0.35);
    expect(defaultZoom(0.6, 0.45)).toBe(0.45);
  });
});
