/**
 * The scale-assignment contract.
 *
 * A scale assignment only verifies because the reference the teacher attaches
 * carries the SAME identity a graded scale run is written to practice history
 * under. ScalePractice records `key: "scale:<label>"` where <label> comes from
 * `exerciseLabel`, and the homework reporter matches a run by
 * `run.key === "<source>:<ext_id>"` — so `scaleAssignment().ext_id` has to be
 * exactly that label.
 *
 * Nothing enforces that at compile time: if `exerciseLabel`'s wording changed on
 * one side only, assignments would go on being posted and students would go on
 * playing them, and the turn-in would just silently never match. These tests pin
 * the joint from both ends, so that drift fails here instead.
 */
import { describe, expect, it } from "vitest";
import { scaleAssignment } from "./PiecePicker.tsx";
import { exerciseLabel } from "../scales/exercises.ts";
import { ROOTS, SCALE_TYPES } from "../scales/scales.ts";
import { pieceKey, SCALE_SOURCE, isScalePiece } from "../api/community.ts";

const G = ROOTS.find((r) => r.name === "G")!;
const IONIAN = SCALE_TYPES.find((t) => t.id === "ionian")!;

describe("scaleAssignment", () => {
  it("keys a scale exactly as ScalePractice writes it to history", () => {
    const attached = scaleAssignment("scales", G, IONIAN);
    // The literal is the point: it's what ScalePractice puts in PracticeRun.key,
    // spelled out rather than recomputed, so a change on either side breaks this.
    expect(attached.ext_id).toBe("G Major (Ionian)");
    expect(attached.uid).toBe("scale:G Major (Ionian)");
    expect(attached.source).toBe(SCALE_SOURCE);
  });

  it("agrees with exerciseLabel across families and keys", () => {
    for (const family of ["scales", "arpeggios", "brokenThirds", "stringCrossing"] as const) {
      for (const root of [G, ROOTS[0]]) {
        for (const type of [IONIAN, SCALE_TYPES[1]]) {
          const attached = scaleAssignment(family, root, type);
          const expected = exerciseLabel(family, {
            root,
            type,
            startOctave: 3,
            octaves: 2,
            direction: "updown",
          });
          expect(attached.ext_id).toBe(expected);
          // The run key the reporter compares against is built from the piece,
          // so it has to come out as history's "scale:<label>".
          expect(
            pieceKey({
              source: attached.source,
              ext_id: attached.ext_id,
              title: attached.title,
              composer: null,
              instrument: null,
              kind: "scale",
              musicxml_url: "",
            }),
          ).toBe(`scale:${expected}`);
        }
      }
    }
  });

  it("carries no sheet URL, which is how the client knows to open Scales", () => {
    const attached = scaleAssignment("scales", G, IONIAN);
    expect(attached.musicxml_url).toBe("");
    expect(
      isScalePiece({
        source: attached.source,
        ext_id: attached.ext_id,
        title: attached.title,
        composer: null,
        instrument: null,
        kind: "scale",
        musicxml_url: "",
      }),
    ).toBe(true);
  });
});
