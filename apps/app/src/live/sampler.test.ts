import { describe, expect, it } from "vitest";
import { instrumentFor, nearestSample, sampleHz } from "./sampler.ts";

/** The grid the server actually ships for piano: every 3 semitones, C1…C7. */
const PIANO_GRID = [
  "C1", "Eb1", "Gb1", "A1", "C2", "Eb2", "Gb2", "A2", "C3", "Eb3", "Gb3", "A3",
  "C4", "Eb4", "Gb4", "A4", "C5", "Eb5", "Gb5", "A5", "C6", "Eb6", "Gb6", "A6", "C7",
].map((n) => sampleHz(n)!);

const SEMITONE = Math.pow(2, 1 / 12);
/** How far a playback rate sits from a whole number of semitones, in cents. */
const centsOff = (rate: number) => {
  const cents = 1200 * Math.log2(rate);
  return Math.abs(cents - Math.round(cents / 100) * 100);
};

describe("sampleHz", () => {
  it("anchors on concert pitch", () => {
    expect(sampleHz("A4")).toBeCloseTo(440, 6);
  });

  it("reads flats — the naming the sample files actually use", () => {
    expect(sampleHz("Eb4")).toBeCloseTo(440 / SEMITONE ** 6, 4); // Eb4 is 6 semitones below A4
    expect(sampleHz("C4")).toBeCloseTo(261.626, 2);
  });

  it("rejects a name that isn't a note (nothing bogus reaches a URL)", () => {
    expect(sampleHz("../etc")).toBeNull();
    expect(sampleHz("H4")).toBeNull();
  });
});

describe("nearestSample", () => {
  it("plays a note we actually recorded at its own speed", () => {
    const pick = nearestSample(PIANO_GRID, sampleHz("C4")!);
    expect(pick).not.toBeNull();
    expect(pick!.rate).toBeCloseTo(1, 6);
  });

  it("never stretches a sample more than a semitone across the shipped grid", () => {
    // The whole justification for a 3-semitone grid: every chromatic note in range is
    // within 1 semitone of a real recording. If this fails, the grid has a hole and
    // notes come out sounding like a slowed tape.
    for (let midi = 24; midi <= 96; midi++) {
      const hz = 440 * Math.pow(2, (midi - 69) / 12);
      const pick = nearestSample(PIANO_GRID, hz);
      expect(pick, `midi ${midi}`).not.toBeNull();
      const shift = Math.abs(Math.log(pick!.rate) / Math.log(SEMITONE));
      expect(shift, `midi ${midi}`).toBeLessThanOrEqual(1.001);
    }
  });

  it("lands in tune — a resampled note is a whole number of semitones off its source", () => {
    const hz = sampleHz("F4")!;
    const pick = nearestSample(PIANO_GRID, hz)!;
    expect(centsOff(pick.rate)).toBeLessThan(0.5);
  });

  it("gives up rather than sound a wildly wrong pitch below the grid", () => {
    // Two octaves under the lowest sample: better to fall back to the synth than to
    // play a bass note that is audibly not the note.
    expect(nearestSample(PIANO_GRID, sampleHz("C1")! / 4)).toBeNull();
  });

  it("has nothing to say about an empty grid or a rest", () => {
    expect(nearestSample([], 440)).toBeNull();
    expect(nearestSample(PIANO_GRID, 0)).toBeNull();
  });
});

describe("instrumentFor", () => {
  it("sends the strings family to the violin samples", () => {
    expect(instrumentFor("Violin")).toBe("violin");
    expect(instrumentFor("Violoncello")).toBe("violin");
    expect(instrumentFor("Viola")).toBe("violin");
  });

  it("sends a piano — including a grand staff's oddly-named parts — to the piano", () => {
    expect(instrumentFor("Piano")).toBe("piano");
    expect(instrumentFor("Flügel")).toBe("piano");
    expect(instrumentFor(undefined)).toBe("piano");
  });
});
