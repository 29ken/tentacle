import { describe, expect, it } from "vitest";
import { wrapBoxMoved } from "./wrapBox.ts";

describe("wrapBoxMoved", () => {
  it("calls a rotation a rotation", () => {
    expect(wrapBoxMoved({ width: 390, height: 780 }, { width: 780, height: 390 })).toBe(true);
    expect(wrapBoxMoved({ width: 390, height: 780 }, { width: 390, height: 620 })).toBe(true);
  });

  it("does NOT call the keyboard a rotation — the wrap did not move", () => {
    // visualViewport shrinks when the keyboard rises (the text-note composer autofocuses), and
    // both readers listen to its resize as a rotation backup. The snap that followed scrolled
    // the sheet to a page top — or the next page — under the player's finger.
    expect(wrapBoxMoved({ width: 390, height: 780 }, { width: 390, height: 780 })).toBe(false);
  });

  it("treats the first settled fit as a change, so mount still snaps as before", () => {
    expect(wrapBoxMoved(null, { width: 390, height: 780 })).toBe(true);
  });
});
