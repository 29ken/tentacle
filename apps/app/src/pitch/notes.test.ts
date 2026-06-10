import { describe, expect, it } from "vitest";
import {
  centsBetween,
  describePitch,
  hzFromMidi,
  midiFromHz,
} from "./notes.ts";

describe("Hz <-> MIDI", () => {
  it("maps A4 to MIDI 69 and back", () => {
    expect(midiFromHz(440)).toBeCloseTo(69, 6);
    expect(hzFromMidi(69)).toBeCloseTo(440, 6);
  });

  it("respects a custom A4 reference", () => {
    expect(midiFromHz(442, 442)).toBeCloseTo(69, 6);
    expect(hzFromMidi(69, 442)).toBeCloseTo(442, 6);
  });
});

describe("centsBetween", () => {
  it("is 0 for identical pitches and 1200 for an octave", () => {
    expect(centsBetween(440, 440)).toBeCloseTo(0, 6);
    expect(centsBetween(880, 440)).toBeCloseTo(1200, 6);
    expect(centsBetween(220, 440)).toBeCloseTo(-1200, 6);
  });
});

describe("describePitch", () => {
  it("names A4 at 440 with ~0 cents", () => {
    const r = describePitch(440);
    expect(r.name).toBe("A");
    expect(r.octave).toBe(4);
    expect(r.midi).toBe(69);
    expect(r.cents).toBeCloseTo(0, 3);
  });

  it("names middle C (261.63 Hz) as C4", () => {
    const r = describePitch(261.6256);
    expect(r.name).toBe("C");
    expect(r.octave).toBe(4);
    expect(r.midi).toBe(60);
  });

  it("names the violin open strings", () => {
    expect(describePitch(hzFromMidi(55))).toMatchObject({ name: "G", octave: 3 });
    expect(describePitch(hzFromMidi(62))).toMatchObject({ name: "D", octave: 4 });
    expect(describePitch(hzFromMidi(69))).toMatchObject({ name: "A", octave: 4 });
    expect(describePitch(hzFromMidi(76))).toMatchObject({ name: "E", octave: 5 });
  });

  it("reports a sharp note as positive cents toward the nearest note", () => {
    const r = describePitch(450); // a bit above A4
    expect(r.name).toBe("A");
    expect(r.cents).toBeGreaterThan(30);
    expect(r.cents).toBeLessThan(50);
  });

  it("reports flat against a higher A4 reference", () => {
    const r = describePitch(440, 442); // 440 is flat when A4 = 442
    expect(r.name).toBe("A");
    expect(r.cents).toBeLessThan(0);
  });
});
