// The stored gain multiplies the mic before anything is graded, so a bad value is
// not a lost preference — it is a wrong score. These cover the ways a stored number
// could be wrong: absent, junk, or outside the range the engine accepts.
//
// Deliberately no localStorage stub. Installing a working one is not a local act:
// every module that persists through it starts persisting for real, and other
// stores' tests quietly rely on storage being absent under node (standing one up
// here made the Hatchery's purse read 35 instead of 15, because its earlier awards
// suddenly survived). So the rule is tested through the pure parseMicGain and the
// wrappers are exercised on the no-storage path they actually take in this env.
import { describe, expect, it } from "vitest";

import { CAL_MAX_GAIN } from "./bowScore.ts";
import { loadMicGain, parseMicGain, saveMicGain } from "./micGain.ts";

describe("parseMicGain", () => {
  it("accepts a gain the engine could have produced", () => {
    expect(parseMicGain("12.5")).toBe(12.5);
    expect(parseMicGain("1")).toBe(1);
    expect(parseMicGain(String(CAL_MAX_GAIN))).toBe(CAL_MAX_GAIN); // the ceiling is valid
  });

  it("reports an unmeasured device rather than guessing a gain", () => {
    // null, not 1: the caller uses it to decide whether to run the pre-roll at all,
    // and "never measured" is exactly the case the pre-roll exists for.
    expect(parseMicGain(null)).toBeNull();
    expect(parseMicGain("")).toBeNull();
  });

  it("rejects a value outside the range the engine accepts", () => {
    // A changed constant or a corrupted entry. Treating it as unmeasured re-runs the
    // measurement, where treating it as a gain would apply it to live audio.
    expect(parseMicGain("junk")).toBeNull();
    expect(parseMicGain("0.2")).toBeNull(); // never attenuates
    expect(parseMicGain(String(CAL_MAX_GAIN + 1))).toBeNull();
    expect(parseMicGain("NaN")).toBeNull();
    expect(parseMicGain("Infinity")).toBeNull();
  });
});

describe("micGain storage", () => {
  it("falls back to unmeasured when there is no storage at all", () => {
    // Private mode, or node. Must not throw — the take still grades, ungained.
    expect(loadMicGain()).toBeNull();
    expect(() => saveMicGain(8)).not.toThrow();
  });
});
