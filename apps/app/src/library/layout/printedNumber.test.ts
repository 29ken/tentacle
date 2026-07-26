import { describe, expect, it } from "vitest";
import { printedMeasureNumber, runningForPrinted } from "./printedNumber.ts";

describe("printedMeasureNumber", () => {
  it("uses the XML number when the file names one", () => {
    // The reported Paganini case: running 30, engraved 27 (a −3 edition offset).
    expect(printedMeasureNumber(30, 27)).toBe(27);
  });

  it("falls back to the running number when the file omits the XML number", () => {
    expect(printedMeasureNumber(5, null)).toBe(5);
    expect(printedMeasureNumber(5, undefined)).toBe(5);
  });

  it("ignores a non-integer XML number (mirrors OSMD's Number.isInteger guard)", () => {
    expect(printedMeasureNumber(5, 4.5)).toBe(5);
    expect(printedMeasureNumber(5, Number.NaN)).toBe(5);
  });

  it("is the identity for editions where the two numberings agree", () => {
    for (const n of [1, 2, 17, 100]) expect(printedMeasureNumber(n, n)).toBe(n);
  });

  it("passes through a pickup numbered 0", () => {
    expect(printedMeasureNumber(1, 0)).toBe(0);
  });
});

describe("runningForPrinted", () => {
  // Running is unique and ascending; printed carries the −3 offset AND a split-bar duplicate.
  const running = [1, 2, 3, 4, 5, 6];
  const printed = [-2, -1, 0, 1, 1, 2]; // measures 4 & 5 both engrave "1" (a split bar)

  it("maps a printed number back to its running number", () => {
    expect(runningForPrinted(0, running, printed)).toBe(3);
    expect(runningForPrinted(2, running, printed)).toBe(6);
  });

  it("resolves a duplicated printed number to the FIRST bar carrying it", () => {
    // "Start the page at printed 1" is the first bar 1 (running 4), the page's true first bar.
    expect(runningForPrinted(1, running, printed)).toBe(4);
  });

  it("returns undefined for a printed number no bar carries", () => {
    expect(runningForPrinted(99, running, printed)).toBeUndefined();
  });

  it("is the identity when running and printed lists match", () => {
    const xs = [1, 2, 3, 4];
    expect(runningForPrinted(3, xs, xs)).toBe(3);
  });
});
