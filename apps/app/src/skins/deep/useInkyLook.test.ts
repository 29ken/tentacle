import { describe, expect, it } from "vitest";
import { COLORWAYS, colorway, useInkyLook } from "./useInkyLook.ts";

describe("your Inky", () => {
  it("starts as the vinyl was photographed, with his own face", () => {
    expect(useInkyLook.getState().colorway).toBe("ink");
    expect(colorway("ink").sprite).toBeTruthy();
  });

  it("every colourway is a real, distinct choice", () => {
    const ids = COLORWAYS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const swatches = COLORWAYS.map((c) => c.swatch);
    expect(new Set(swatches).size).toBe(swatches.length);
    for (const c of COLORWAYS) {
      expect(c.swatch).toMatch(/^#[0-9a-f]{6}$/);
      expect(c.eyeKey).toBeTruthy();
    }
  });

  it("keeps a valid choice when handed nonsense", () => {
    useInkyLook.getState().setColorway("lume");
    expect(useInkyLook.getState().colorway).toBe("lume");
    useInkyLook.getState().setColorway("chartreuse");
    expect(useInkyLook.getState().colorway).toBe("lume");
    useInkyLook.getState().setColorway("ink"); // reset for other tests
  });

  it("falls back to the plain vinyl for an unknown colourway", () => {
    expect(colorway("nope").id).toBe("ink");
  });

  it("gives every colourway its own render", () => {
    const sprites = COLORWAYS.map((c) => c.sprite);
    expect(new Set(sprites).size).toBe(sprites.length);
  });
});
