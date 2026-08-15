// A beginner will do exactly what this says. So the two things worth pinning
// are that it never sends them to a peg for a job the fine tuner should do, and
// that it never points at the wrong string when they aren't tuning at all.
import { describe, expect, it } from "vitest";

import { STRING_INSTRUMENTS } from "../state/useInstrument.ts";
import {
  FINE_TUNER_CENTS,
  IN_TUNE_CENTS,
  guidance,
  nearestString,
  stringLabel,
} from "./guide.ts";

const violin = STRING_INSTRUMENTS.find((i) => i.id === "violin")!;
const cello = STRING_INSTRUMENTS.find((i) => i.id === "cello")!;

describe("nearestString", () => {
  it("names the open string being played", () => {
    expect(nearestString(69, violin)?.name).toBe("A4"); // A4 = 69
    expect(nearestString(55, violin)?.name).toBe("G3");
  });

  it("still finds it when the string is well out of tune", () => {
    expect(nearestString(68, violin)?.name).toBe("A4"); // a semitone flat
    expect(nearestString(70, violin)?.name).toBe("A4"); // a semitone sharp
  });

  it("says nothing for a note that isn't an open string", () => {
    // A stopped note mid-piece must not drag the guide onto a peg.
    expect(nearestString(64, violin)).toBeNull(); // E4 — between G3 and A4
  });

  it("works off the player's own instrument, not a hardcoded violin", () => {
    expect(nearestString(36, cello)?.name).toBe("C2");
    expect(nearestString(36, violin)).toBeNull(); // way below a violin's range
  });

  it("is null with nothing heard", () => {
    expect(nearestString(null, violin)).toBeNull();
  });
});

describe("stringLabel", () => {
  it("drops the octave — the player thinks 'the A string'", () => {
    expect(stringLabel("A4")).toBe("A");
    expect(stringLabel("C2")).toBe("C");
  });
});

describe("guidance", () => {
  it("stops instructing once it's in tune", () => {
    expect(guidance(0, "A4").action).toBe("in-tune");
    expect(guidance(IN_TUNE_CENTS, "A4").action).toBe("in-tune");
    expect(guidance(-IN_TUNE_CENTS, "A4").label).toBe("A is in tune");
  });

  it("sends a small correction to the FINE TUNER, not the peg", () => {
    // A beginner who reaches for a peg to fix 8 cents ends up further out than
    // they started, or snaps the string.
    const g = guidance(-8, "A4");
    expect(g.tool).toBe("fine-tuner");
    // A screw is unambiguous, so rotation is safe to name: righty-tighty
    // raises pitch on every fine tuner made.
    expect(g.label).toBe("Too low — turn the A fine tuner to the right a little");
    expect(guidance(8, "A4").label).toBe("Too high — turn the A fine tuner to the left a little");
  });

  it("sends everything to the peg when the instrument has no fine tuners", () => {
    const g = guidance(-8, "A4", false);
    expect(g.tool).toBe("peg");
    expect(g.label).toBe("Too low — tighten the A peg");
  });

  it("the violin E keeps its fine tuner even with the toggle off", () => {
    // A violin E is steel and virtually always carries one — many won't hold
    // tune from the peg at all.
    const g = guidance(-8, "E5", false, true);
    expect(g.tool).toBe("fine-tuner");
    expect(g.label).toBe("Too low — turn the E fine tuner to the right a little");
    // The other strings still go to the peg.
    expect(guidance(-8, "A4", false, true).tool).toBe("peg");
    // And without the violin-only flag (viola/cello/bass), E gets no exception —
    // a double bass's LOWEST string is also lettered E.
    expect(guidance(-8, "E5", false, false).tool).toBe("peg");
  });

  it("sends a big correction to the peg", () => {
    const g = guidance(-40, "A4");
    expect(g.tool).toBe("peg");
    expect(g.label).toBe("Too low — tighten the A peg");
  });

  it("switches tools at the fine tuner's limit", () => {
    expect(guidance(FINE_TUNER_CENTS, "A4").tool).toBe("fine-tuner");
    expect(guidance(FINE_TUNER_CENTS + 1, "A4").tool).toBe("peg");
  });

  it("gets the direction right in both senses", () => {
    expect(guidance(-30, "D4").action).toBe("tighten"); // flat → raise
    expect(guidance(30, "D4").action).toBe("loosen"); // sharp → lower
  });

  it("never claims a rotation direction FOR A PEG", () => {
    // Which way a peg turns to raise pitch depends on which side of the scroll
    // it sits — an instruction that says "clockwise" is backwards for half the
    // pegs on the instrument. The drawing carries the direction instead.
    // (Fine tuners are screws and DO get "to the right" — that's safe.)
    for (const cents of [-50, -30, 30, 50]) {
      expect(guidance(cents, "A4").label).not.toMatch(/clock|left|right|towards|away/i);
    }
    for (const cents of [-20, -10, 10, 20]) {
      expect(guidance(cents, "A4", false).label).not.toMatch(/clock|left|right|towards|away/i);
    }
  });

  it("names the string the player is holding, whatever instrument it is", () => {
    expect(guidance(-40, "C2").label).toContain("C peg");
  });
});
