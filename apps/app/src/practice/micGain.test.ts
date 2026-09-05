// The stored gain multiplies the mic before anything is graded, so a bad value is
// not a lost preference — it is a wrong score. These cover the ways a stored number
// could be wrong: absent, junk, or out of the range the engine can accept.
import { afterEach, describe, expect, it, vi } from "vitest";

import { CAL_MAX_GAIN } from "./bowScore.ts";
import { loadMicGain, saveMicGain } from "./micGain.ts";

/** Node/vitest has no localStorage (see canStore), so stand one up per test. */
function withStorage(seed?: string) {
  const map = new Map<string, string>();
  if (seed !== undefined) map.set("tentacle.bow.micGain.v1", seed);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  });
  return map;
}

afterEach(() => vi.unstubAllGlobals());

describe("micGain", () => {
  it("reads back what it stored", () => {
    withStorage();
    saveMicGain(12.5);
    expect(loadMicGain()).toBe(12.5);
  });

  it("reports an unmeasured device rather than guessing a gain", () => {
    withStorage();
    // null, not 1: the caller uses it to decide whether to run the pre-roll at all,
    // and "never measured" is exactly the case the pre-roll exists for.
    expect(loadMicGain()).toBeNull();
  });

  it("falls back when there is no storage at all", () => {
    expect(loadMicGain()).toBeNull(); // private mode, or node
  });

  it("rejects a stored value outside the range the engine accepts", () => {
    // A changed constant or a corrupted entry. Treating it as unmeasured re-runs the
    // measurement, where treating it as a gain would apply it to live audio.
    withStorage("junk");
    expect(loadMicGain()).toBeNull();
    withStorage("0.2");
    expect(loadMicGain()).toBeNull(); // never attenuates
    withStorage(String(CAL_MAX_GAIN + 1));
    expect(loadMicGain()).toBeNull();
    withStorage(String(CAL_MAX_GAIN));
    expect(loadMicGain()).toBe(CAL_MAX_GAIN); // the ceiling itself is valid
  });
});
