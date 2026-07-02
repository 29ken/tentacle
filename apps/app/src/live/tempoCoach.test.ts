import { describe, expect, it } from "vitest";
import { tempoAdvice, RUNG_FLOOR } from "./tempoCoach.ts";

describe("tempoAdvice", () => {
  it("a cleared take climbs one rung, capped at the score's own tempo", () => {
    expect(tempoAdvice(88, 72, 120)).toEqual({ kind: "climb", bpm: 80 });
    expect(tempoAdvice(88, 116, 120)).toEqual({ kind: "climb", bpm: 120 }); // cap, not 124
    expect(tempoAdvice(88, 72, null)).toEqual({ kind: "climb", bpm: 80 }); // unknown summit
  });

  it("clearing at (or past) the score tempo is the summit", () => {
    expect(tempoAdvice(90, 120, 120)).toEqual({ kind: "summit", bpm: 120 });
    expect(tempoAdvice(90, 132, 120)).toEqual({ kind: "summit", bpm: 132 });
  });

  it("a rough take drops a rung but never below the floor", () => {
    expect(tempoAdvice(55, 72, 120)).toEqual({ kind: "drop", bpm: 64 });
    expect(tempoAdvice(55, RUNG_FLOOR + 4, 120)).toEqual({ kind: "drop", bpm: RUNG_FLOOR });
    expect(tempoAdvice(55, RUNG_FLOOR, 120)).toEqual({ kind: "hold", bpm: RUNG_FLOOR });
  });

  it("a near-miss holds the tempo; no advice without a tempo", () => {
    expect(tempoAdvice(78, 72, 120)).toEqual({ kind: "hold", bpm: 72 });
    expect(tempoAdvice(78, null, 120)).toBeNull();
  });
});
