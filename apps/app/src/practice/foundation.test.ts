// The ladder is the only thing standing between a first-week player and a
// one-octave scale they can't play, so these check the two ways it could quietly
// fail: a rung that reaches past the fingers it claims to use, and a ladder that
// never gets out of the way once it's done.
import { describe, expect, it } from "vitest";

import { buildFoundation, buildExercise } from "../scales/exercises.ts";
import { rootByName, scaleTypeById } from "../scales/scales.ts";
import {
  FOUNDATION_LADDER,
  dStringOctave,
  foundationPreset,
  ladderComplete,
  nextRung,
  rungPosition,
} from "./foundation.ts";

const MAJOR = scaleTypeById("ionian");
const D = rootByName("D");

const VIOLIN = [
  { name: "G3", midi: 55 }, { name: "D4", midi: 62 },
  { name: "A4", midi: 69 }, { name: "E5", midi: 76 },
];
const CELLO = [
  { name: "C2", midi: 36 }, { name: "G2", midi: 43 },
  { name: "D3", midi: 50 }, { name: "A3", midi: 57 },
];
const BASS = [
  { name: "E1", midi: 28 }, { name: "A1", midi: 33 },
  { name: "D2", midi: 38 }, { name: "G2", midi: 43 },
];

describe("buildFoundation", () => {
  it("span 1 is the open string alone — no left hand at all", () => {
    const slots = buildFoundation(D, MAJOR, 4, 1);
    const midis = new Set(slots.flatMap((s) => s.pitches.map((p) => p.midi)));
    expect(midis.size).toBe(1);
  });

  it("runs up and back down without repeating the top note", () => {
    // D E F# G F# E D — the turn happens once.
    const notes = buildFoundation(D, MAJOR, 4, 4).flatMap((s) => s.pitches.map((p) => p.midi));
    expect(notes).toEqual([62, 64, 66, 67, 66, 64, 62]);
  });

  it("stays inside the span it claims", () => {
    // The whole point of a rung: three fingers means three fingers. If this ever
    // reaches further, a beginner is handed notes they physically can't place.
    for (const span of [1, 2, 3, 4, 5]) {
      const notes = buildFoundation(D, MAJOR, 4, span).flatMap((s) =>
        s.pitches.map((p) => p.midi),
      );
      expect(new Set(notes).size).toBeLessThanOrEqual(span);
    }
  });

  it("plays a pattern as written, so a rung can be a tune", () => {
    const notes = buildFoundation(D, MAJOR, 4, 3, [2, 1, 0]).flatMap((s) =>
      s.pitches.map((p) => p.midi),
    );
    expect(notes).toEqual([66, 64, 62]);
  });

  it("drops a pattern index past the span rather than folding it back", () => {
    // Silently clamping would hide a broken rung behind a plausible drill.
    const notes = buildFoundation(D, MAJOR, 4, 2, [0, 1, 9]).flatMap((s) =>
      s.pitches.map((p) => p.midi),
    );
    expect(notes).toEqual([62, 64]);
  });

  it("is reachable through buildExercise like every other family", () => {
    const slots = buildExercise("foundation", {
      root: D, type: MAJOR, startOctave: 4, octaves: 1, direction: "up", span: 2,
    });
    expect(slots.length).toBeGreaterThan(0);
  });
});

describe("the ladder", () => {
  it("hands out rungs in order and then stops", () => {
    let cleared: string[] = [];
    const seen: string[] = [];
    for (let i = 0; i < FOUNDATION_LADDER.length; i++) {
      const r = nextRung(cleared);
      expect(r).not.toBeNull();
      seen.push(r!.id);
      cleared = [...cleared, r!.id];
    }
    expect(seen).toEqual(FOUNDATION_LADDER.map((r) => r.id));
    // Finished: it must get out of the way, or a player who has earned the
    // one-octave scale never sees one again.
    expect(nextRung(cleared)).toBeNull();
    expect(ladderComplete(cleared)).toBe(true);
  });

  it("skips what's already cleared, whatever order it was cleared in", () => {
    expect(nextRung(["open-d"])?.id).toBe("first-finger");
    expect(nextRung(["first-finger"])?.id).toBe("open-d");
  });

  it("is not complete part-way through", () => {
    expect(ladderComplete([])).toBe(false);
    expect(ladderComplete(["open-d"])).toBe(false);
  });

  it("numbers rungs for a progress line", () => {
    expect(rungPosition(FOUNDATION_LADDER[0])).toEqual({ index: 1, total: 6 });
    expect(rungPosition(FOUNDATION_LADDER[5])).toEqual({ index: 6, total: 6 });
  });

  it("every rung's tune stays inside its own span", () => {
    for (const r of FOUNDATION_LADDER) {
      for (const i of r.pattern ?? []) expect(i).toBeLessThan(r.span);
    }
  });

  it("climbs — each rung uses at least as many notes as the last", () => {
    const spans = FOUNDATION_LADDER.map((r) => r.span);
    // Rung 4 is the tune, which deliberately drops back to three notes; every
    // other step is monotonic.
    const withoutTune = FOUNDATION_LADDER.filter((r) => !r.pattern).map((r) => r.span);
    expect([...withoutTune].sort((a, b) => a - b)).toEqual(withoutTune);
    expect(spans[0]).toBe(1);
  });
});

describe("foundationPreset", () => {
  it("lands on the D string for every bowed instrument", () => {
    expect(dStringOctave(VIOLIN)).toBe(4);
    expect(dStringOctave(CELLO)).toBe(3);
    expect(dStringOctave(BASS)).toBe(2);
  });

  it("falls back sanely for an instrument with no D string", () => {
    expect(dStringOctave([{ name: "C3", midi: 48 }, { name: "G3", midi: 55 }])).toBe(3);
  });

  it("fully specifies the exercise, so nothing is left to configure", () => {
    const p = foundationPreset(FOUNDATION_LADDER[2], VIOLIN);
    expect(p).toMatchObject({ family: "foundation", rootName: "D", startOctave: 4, span: 4 });
    expect(p.bpm).toBeGreaterThan(0);
    expect(p.tag).toBe("foundation:three-fingers");
  });

  it("carries the tune's pattern through", () => {
    const tune = FOUNDATION_LADDER.find((r) => r.pattern)!;
    expect(foundationPreset(tune, VIOLIN).pattern).toEqual(tune.pattern);
  });
});
