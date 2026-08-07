import { describe, expect, it } from "vitest";
import { COLORWAYS, colorway, useInkyLook } from "./useInkyLook.ts";

describe("your Inky", () => {
  it("starts as the vinyl was photographed, with his own face", () => {
    expect(useInkyLook.getState().colorway).toBe("ink");
    expect(colorway("ink").tint).toBeNull(); // he IS black — nothing to tint
  });

  it("every colourway is a real, distinct choice", () => {
    const ids = COLORWAYS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tints = COLORWAYS.filter((c) => c.tint).map((c) => c.tint);
    expect(new Set(tints).size).toBe(tints.length);
    for (const c of COLORWAYS) {
      expect(c.strength).toBeGreaterThanOrEqual(0);
      expect(c.strength).toBeLessThanOrEqual(1);
    }
  });

  it("keeps a valid choice when handed nonsense", () => {
    useInkyLook.getState().setColorway("lume");
    expect(useInkyLook.getState().colorway).toBe("lume");
    useInkyLook.getState().setColorway("chartreuse");
    expect(useInkyLook.getState().colorway).toBe("lume");
    useInkyLook.getState().setColorway("ink"); // reset for other tests
  });

  it("falls back to the untinted vinyl for an unknown colourway", () => {
    expect(colorway("nope").id).toBe("ink");
  });

  it("gives every colourway its own render", () => {
    const sprites = COLORWAYS.map((c) => c.sprite);
    expect(new Set(sprites).size).toBe(sprites.length);
  });
});
