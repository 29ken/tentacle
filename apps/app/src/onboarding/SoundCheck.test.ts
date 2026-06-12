import { describe, expect, it } from "vitest";
import { isOnboarded, markOnboarded, preferredA4 } from "./SoundCheck.tsx";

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
