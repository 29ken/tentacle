// A beginner will do exactly what this says. So the two things worth pinning
// are that it never sends them to a peg for a job the fine tuner should do, and
// that it never points at the wrong string when they aren't tuning at all.
import { describe, expect, it } from "vitest";

import { STRING_INSTRUMENTS } from "../state/useInstrument.ts";
import {
  FINE_TUNER_CENTS,
  IN_TUNE_CENTS,
  FAR_OFF_CENTS,
  guidance,
  nearestString,
  stringLabel,
  tuningTarget,
} from "./guide.ts";

const violin = STRING_INSTRUMENTS.find((i) => i.id === "violin")!;
const viola = STRING_INSTRUMENTS.find((i) => i.id === "viola")!;
const cello = STRING_INSTRUMENTS.find((i) => i.id === "cello")!;
const bass = STRING_INSTRUMENTS.find((i) => i.id === "bass")!;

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

describe("tuningTarget", () => {
  it("follows what's being heard when nothing is pinned", () => {
    expect(tuningTarget(69, null, violin)?.name).toBe("A4");
  });

  it("is null for a note that is no open string — NOT the lowest one", () => {
    // The whole point. The picture falls back to the lowest string so it is
    // never empty; measuring against that fallback is what made the screen say
    // "Too high — loosen the G peg" about a note nowhere near G.
    expect(tuningTarget(64, null, violin)).toBeNull(); // E4, a stopped note
    expect(tuningTarget(48, null, violin)).toBeNull(); // C3, well under the G
  });

  it("a tap wins, however far out the string is", () => {
    // The rescue for an instrument too slack for the auto-pick to guess.
    expect(tuningTarget(64, 55, violin)?.name).toBe("G3");
    expect(tuningTarget(null, 76, violin)?.name).toBe("E5");
  });

  it("ignores a pin that isn't a string on this instrument", () => {
    // A cello C2 pin surviving a switch to violin must not win.
    expect(tuningTarget(69, 36, violin)?.name).toBe("A4");
    expect(tuningTarget(64, 36, violin)).toBeNull();
  });

  it("works off the player's own instrument", () => {
    // A4 is an open string on violin and viola, a stopped note on a bass.
    expect(tuningTarget(69, null, viola)?.name).toBe("A4");
    expect(tuningTarget(43, null, cello)?.name).toBe("G2");
    expect(tuningTarget(69, null, bass)).toBeNull();
  });

  it("is null with nothing heard and nothing pinned", () => {
    expect(tuningTarget(null, null, violin)).toBeNull();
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

  it("names no peg for a note that is a different string, however it was pinned", () => {
    // A pinned E with the A string under the bow reads 700 cents flat. That is
    // not a slack E; tightening the E peg never moves the reading, and a
    // beginner who keeps tightening breaks the string. The same the other way:
    // a pinned A with the E sounding is not a sharp A to loosen.
    for (const [cents, string] of [
      [-700, "E5"],
      [700, "A4"],
      [-500, "E1"],
    ] as const) {
      const g = guidance(cents, string);
      expect(g.action).toBe("unsure");
      expect(g.label).not.toMatch(/peg|fine tuner/);
      expect(g.label).toContain(`open ${stringLabel(string)}`);
      expect(g.cents).toBe(cents);
    }
    // A string sitting a few semitones flat out of its case is still that
    // string, and still gets walked in by the peg.
    expect(guidance(-FAR_OFF_CENTS + 1, "A4")).toMatchObject({ action: "tighten", tool: "peg" });
    expect(guidance(-FAR_OFF_CENTS, "A4").action).toBe("unsure");
    expect(guidance(-FAR_OFF_CENTS, "A4", false).action).toBe("unsure");
  });
});
