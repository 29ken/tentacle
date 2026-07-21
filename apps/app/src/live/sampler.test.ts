import { describe, expect, it } from "vitest";
import {
  instrumentFor,
  loudnessGain,
  maxWindowRms,
  nearestSample,
  sampleHz,
  tunedHz,
} from "./sampler.ts";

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

  it("covers the top of the keyboard from the top sample — no synth cliff at C7", () => {
    // The grid ends at C7. Playback used to fall back to the (much louder) synth above
    // C7+2st, so a run past D7 suddenly blared. The top sample now stretches to C8.
    const top = PIANO_GRID.length - 1;
    for (const name of ["D7", "G7", "C8"]) {
      const pick = nearestSample(PIANO_GRID, sampleHz(name)!);
      expect(pick, name).not.toBeNull();
      expect(pick!.index, name).toBe(top);
    }
    expect(nearestSample(PIANO_GRID, sampleHz("C8")!)!.rate).toBeCloseTo(2, 5);
    // Above C8 there is no piano note to imitate — give up rather than chipmunk further.
    expect(nearestSample(PIANO_GRID, sampleHz("D8")!)).toBeNull();
  });

  it("reaches a few semitones below the bottom sample — A0 still sounds like a piano", () => {
    const a0 = nearestSample(PIANO_GRID, sampleHz("A0")!);
    expect(a0).not.toBeNull();
    expect(a0!.index).toBe(0);
    // …but not indefinitely: slowed-down tape grows obvious fast in the bass.
    expect(nearestSample(PIANO_GRID, sampleHz("E0")!)).toBeNull();
  });
});

describe("tunedHz", () => {
  it("corrects a sample the table says is sharp", () => {
    // The violin A6 render measures ~+11.5c sharp. Its true pitch is above nominal, so
    // the grid keys it there and the resample rate pulls it back down into tune.
    const trueHz = tunedHz("violin", "A6")!;
    expect(trueHz).toBeGreaterThan(sampleHz("A6")!);
    const pick = nearestSample([trueHz], sampleHz("A6")!)!;
    expect(pick.rate * trueHz).toBeCloseTo(sampleHz("A6")!, 6);
  });

  it("makes octaves come out pure even when the two samples err differently", () => {
    // The regression Ken heard: A5 and A6 renders are mistuned by DIFFERENT amounts, so
    // an octave played from them beat audibly. On the corrected grid, the two sounding
    // pitches are exactly a factor of 2 apart.
    const grid = [tunedHz("violin", "A5")!, tunedHz("violin", "A6")!];
    const lo = nearestSample(grid, sampleHz("A5")!)!;
    const hi = nearestSample(grid, sampleHz("A6")!)!;
    expect((hi.rate * grid[hi.index]) / (lo.rate * grid[lo.index])).toBeCloseTo(2, 6);
  });

  it("leaves unmeasured names and future instruments untouched", () => {
    expect(tunedHz("piano", "D4")).toBeCloseTo(sampleHz("D4")!, 6); // not in the table
    expect(tunedHz("piano", "../etc")).toBeNull();
  });
});

describe("loudness normalization", () => {
  /** A fake decoded buffer: a steady sine of the given amplitude. */
  const sineBuffer = (amp: number, sampleRate = 44100, seconds = 0.5) => {
    const data = new Float32Array(Math.round(sampleRate * seconds));
    for (let i = 0; i < data.length; i++) data[i] = amp * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    return { getChannelData: () => data, sampleRate };
  };

  it("measures a steady tone's RMS", () => {
    // RMS of a sine is amplitude/√2.
    expect(maxWindowRms(sineBuffer(0.5))).toBeCloseTo(0.5 / Math.SQRT2, 2);
  });

  it("boosts the quiet FluidR3 masters up to the reference", () => {
    // The shipped mp3s sit around 0.02–0.04 RMS — far too quiet at any device volume.
    const gain = loudnessGain(maxWindowRms(sineBuffer(0.05)));
    expect(gain * 0.035).toBeCloseTo(0.35, 1); // lands near the reference loudness
    expect(loudnessGain(0.35)).toBeCloseTo(1, 6); // an already-correct master passes through
  });

  it("is capped so a defective near-silent file can't scream its noise floor", () => {
    expect(loudnessGain(1e-6)).toBe(40);
    expect(loudnessGain(0)).toBe(1); // digital silence: nothing to normalize
    expect(loudnessGain(3)).toBe(0.25); // absurdly hot master is tamed, not trusted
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
