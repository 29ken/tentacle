/**
 * The keyboard of a segmented control, pressed key by key.
 *
 * There is no DOM here to focus a button in, so the whole decision — which
 * item a key moves to — lives in a pure helper and is exercised as arithmetic.
 * What this holds is the WAI-ARIA promise a radiogroup makes the moment it
 * announces itself: the arrows walk the items and wrap, Home/End jump, a
 * disabled item is stepped over, and every other key is left to the browser.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nextSegmentIndex, tabbableSegmentIndex } from "./segmented.ts";

describe("nextSegmentIndex", () => {
  it("walks right and down, wrapping at the end", () => {
    expect(nextSegmentIndex(0, "ArrowRight", 3)).toBe(1);
    expect(nextSegmentIndex(1, "ArrowDown", 3)).toBe(2);
    expect(nextSegmentIndex(2, "ArrowRight", 3)).toBe(0);
  });

  it("walks left and up, wrapping at the start", () => {
    expect(nextSegmentIndex(2, "ArrowLeft", 3)).toBe(1);
    expect(nextSegmentIndex(1, "ArrowUp", 3)).toBe(0);
    expect(nextSegmentIndex(0, "ArrowLeft", 3)).toBe(2);
  });

  it("jumps to either end", () => {
    expect(nextSegmentIndex(1, "Home", 4)).toBe(0);
    expect(nextSegmentIndex(1, "End", 4)).toBe(3);
  });

  it("leaves every other key to the browser", () => {
    for (const key of ["Tab", "Enter", " ", "a", "Escape", "PageDown"]) {
      expect(nextSegmentIndex(1, key, 3)).toBeNull();
    }
  });

  it("steps over disabled items, wrapping past them too", () => {
    const disabled = (i: number) => i === 1 || i === 3;
    expect(nextSegmentIndex(0, "ArrowRight", 4, disabled)).toBe(2);
    expect(nextSegmentIndex(2, "ArrowRight", 4, disabled)).toBe(0);
    expect(nextSegmentIndex(0, "ArrowLeft", 4, disabled)).toBe(2);
    expect(nextSegmentIndex(0, "End", 4, disabled)).toBe(2);
    expect(nextSegmentIndex(2, "Home", 4, disabled)).toBe(0);
  });

  it("has nowhere to go when everything is disabled, or there is nothing", () => {
    expect(nextSegmentIndex(0, "ArrowRight", 3, () => true)).toBeNull();
    expect(nextSegmentIndex(0, "Home", 3, () => true)).toBeNull();
    expect(nextSegmentIndex(0, "ArrowRight", 0)).toBeNull();
  });

  it("enters from the edge a step points at when nothing is chosen", () => {
    expect(nextSegmentIndex(-1, "ArrowRight", 3)).toBe(0);
    expect(nextSegmentIndex(-1, "ArrowLeft", 3)).toBe(2);
    expect(nextSegmentIndex(-1, "ArrowRight", 3, (i) => i === 0)).toBe(1);
  });

  it("stays put when the only enabled item is the current one", () => {
    expect(nextSegmentIndex(1, "ArrowRight", 3, (i) => i !== 1)).toBe(1);
  });
});

describe("tabbableSegmentIndex", () => {
  it("is the chosen item", () => {
    expect(tabbableSegmentIndex(2, 3)).toBe(2);
  });

  it("falls back to the first enabled item when nothing usable is chosen", () => {
    expect(tabbableSegmentIndex(-1, 3)).toBe(0);
    expect(tabbableSegmentIndex(0, 3, (i) => i === 0)).toBe(1);
    expect(tabbableSegmentIndex(-1, 3, () => true)).toBe(-1);
  });
});

/**
 * The wiring the helper cannot see. No harness mounts the component, so the
 * source is read for the attributes the pattern is made of — each one a thing a
 * screen reader either hears or does not.
 */
describe("Segmented wires the pattern", () => {
  const src = readFileSync(new URL("./Segmented.tsx", import.meta.url), "utf8");

  it("roves the tabindex and moves focus with the selection", () => {
    expect(src).toMatch(/tabIndex=\{i === tabbable \? 0 : -1\}/);
    expect(src).toMatch(/items\.current\[to\]\?\.focus\(\)/);
    expect(src).toMatch(/nextSegmentIndex\(/);
  });

  it("checks a radio, selects a tab, and names a tab's panel", () => {
    expect(src).toMatch(/aria-checked=\{itemRole === "radio" \? on : undefined\}/);
    expect(src).toMatch(/aria-selected=\{itemRole === "tab" \? on : undefined\}/);
    expect(src).toMatch(/aria-controls=\{itemRole === "tab" \? o\.panelId : undefined\}/);
  });

  it("never submits the form it sits in", () => {
    expect(src).toMatch(/type="button"/);
  });
});
