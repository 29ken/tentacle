import { describe, expect, it } from "vitest";
import {
  isOnboarded,
  levelHint,
  markOnboarded,
  micLevel,
  preferredA4,
  RMS_HOT,
  RMS_QUIET,
  RMS_SILENT,
} from "./SoundCheck.tsx";

describe("Sound Check persistence", () => {
  it("treats a storage-less environment as already onboarded (no nagging)", () => {
    // vitest's node env has no functional localStorage -> canStore() is false.
    expect(isOnboarded()).toBe(true);
    expect(() => markOnboarded()).not.toThrow();
  });

  it("falls back to A4=442 without storage", () => {
    expect(preferredA4()).toBe(442);
  });
});

describe("micLevel quality bands", () => {
  it("classifies silence, too-quiet, good, and too-hot", () => {
    expect(micLevel(0)).toBe("silent");
    expect(micLevel(RMS_SILENT - 0.001)).toBe("silent");
    expect(micLevel(RMS_QUIET - 0.001)).toBe("quiet");
    expect(micLevel(0.1)).toBe("good");
    expect(micLevel(RMS_HOT + 0.1)).toBe("hot");
  });

  it("orders the thresholds and treats the band boundaries as good", () => {
    expect(RMS_SILENT).toBeLessThan(RMS_QUIET);
    expect(RMS_QUIET).toBeLessThan(RMS_HOT);
    expect(micLevel(RMS_QUIET)).toBe("good"); // >= QUIET is good
    expect(micLevel(RMS_HOT)).toBe("good"); // <= HOT is good
  });
});

describe("levelHint", () => {
  it("has a different thing to say for every band, and says what to do", () => {
    // The line is spoken as well as shown (announce), so each band must be its
    // own sentence: the same words for "quiet" and "silent" would read as no
    // change to a screen reader, and the coaching is the point of the step.
    const hints = (["silent", "quiet", "good", "hot"] as const).map(levelHint);
    expect(new Set(hints).size).toBe(4);
    expect(levelHint("silent")).toMatch(/nothing's coming through/);
    expect(levelHint("quiet")).toMatch(/closer|louder/);
    expect(levelHint("hot")).toMatch(/ease off|move the phone back/);
    expect(levelHint("good")).toMatch(/Good, clear level/);
  });
});
