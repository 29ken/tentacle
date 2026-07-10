import { describe, expect, it } from "vitest";
import { parseHomework } from "./homework.ts";

describe("parseHomework", () => {
  it("pulls tempo and a measure range from a typical instruction", () => {
    expect(parseHomework("Practise mm. 12–16 legato at 60 BPM")).toEqual({
      bpm: 60,
      measures: "12–16",
    });
  });

  it("handles hyphen ranges and 'to' and 'measures'/'bars' wording", () => {
    expect(parseHomework("Loop bars 4-8 slowly").measures).toBe("4–8");
    expect(parseHomework("measures 20 to 24, watch intonation").measures).toBe("20–24");
  });

  it("reads a single measure", () => {
    expect(parseHomework("Fix the shift in m. 9").measures).toBe("9");
  });

  it("accepts '80 beats per minute' phrasing", () => {
    expect(parseHomework("scales at 80 beats per minute").bpm).toBe(80);
  });

  it("ignores out-of-range tempo and lines with no hints", () => {
    expect(parseHomework("relax the bow hold")).toEqual({});
    expect(parseHomework("practise for 500 bpm").bpm).toBeUndefined();
  });
});
