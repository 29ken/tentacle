import { describe, expect, it } from "vitest";
import { COLORWAYS, FACES, colorway, useInkyLook } from "./useInkyLook.ts";

describe("your Inky", () => {
  it("starts as the vinyl was photographed, with his own face", () => {
    expect(useInkyLook.getState().colorway).toBe("ink");
    expect(useInkyLook.getState().face).toBe("normal");
    expect(colorway("ink").tint).toBeNull(); // no tint = the render untouched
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

  it("keeps the two axes independent and ignores nonsense", () => {
    useInkyLook.getState().setColorway("lume");
    useInkyLook.getState().setFace("wink");
    expect(useInkyLook.getState().colorway).toBe("lume");
    expect(useInkyLook.getState().face).toBe("wink");
    // an unknown id must never blank out a valid choice
    useInkyLook.getState().setColorway("chartreuse");
    useInkyLook.getState().setFace("smug" as never);
    expect(useInkyLook.getState().colorway).toBe("lume");
    expect(useInkyLook.getState().face).toBe("wink");
    useInkyLook.getState().setColorway("ink"); // reset for other tests
    useInkyLook.getState().setFace("normal");
  });

  it("falls back to the untinted vinyl for an unknown colourway", () => {
    expect(colorway("nope").id).toBe("ink");
  });

  it("offers an expression for every face the art provides", () => {
    expect(FACES.map((f) => f.id).sort()).toEqual(["grin", "normal", "surprised", "wink"]);
  });
});
