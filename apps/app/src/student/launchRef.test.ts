import { describe, expect, it } from "vitest";

import { EXERCISE_ACTIVITY, canLaunchRef, parseRef } from "./launchRef.ts";

describe("recommendation refs", () => {
  it("does not resolve inherited Object.prototype keys as exercises", () => {
    // EXERCISE_ACTIVITY is a plain object, so `EXERCISE_ACTIVITY["toString"]`
    // returned a function — truthy — and a ref of "toString" was handed on as a
    // launch target with a function where a view name belonged.
    for (const key of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
      expect(parseRef(key)).toBeNull();
    }
  });

  it("resolves the three shapes the server actually mints", () => {
    // baseline.py mints exactly these: a bare catalog id, builtin:<score>, tool:<name>.
    expect(parseRef("ex_shift_ladder")).toEqual({ kind: "exercise", target: "scales" });
    expect(parseRef("ex_rhythm_subdivision")).toEqual({ kind: "exercise", target: "metronome" });
    expect(parseRef("builtin:minuet_g")).toEqual({ kind: "builtin", scoreId: "minuet_g" });
    expect(parseRef("tool:tuner")).toEqual({ kind: "tool", target: "tuner" });
  });

  it("covers every exercise in the server's catalog", () => {
    // If baseline.py's EXERCISE_CATALOG grows and this list doesn't, the new drill
    // silently loses its Start button. Fail here instead, where it's cheap to fix.
    const serverCatalog = [
      "ex_scale_long_tones",
      "ex_octave_frame",
      "ex_shift_ladder",
      "ex_rhythm_subdivision",
      "ex_open_string_lanes",
      "ex_string_crossing_arps",
      "ex_articulation_patterns",
      "ex_vibrato_pulses",
      "ex_dynamic_swells",
    ];
    for (const id of serverCatalog) {
      expect(canLaunchRef(id), `${id} has no activity mapped`).toBe(true);
    }
    expect(Object.keys(EXERCISE_ACTIVITY).sort()).toEqual([...serverCatalog].sort());
  });

  it("degrades instead of breaking on anything it doesn't recognise", () => {
    // Version skew is normal: the server ships a new exercise before the app does.
    // The right answer is "no Start button", not a crash or the wrong screen.
    expect(parseRef("ex_something_the_server_added_today")).toBeNull();
    expect(parseRef("tool:teleporter")).toBeNull();
    expect(parseRef("builtin:")).toBeNull();
    expect(parseRef("")).toBeNull();
    expect(parseRef(undefined)).toBeNull();
    expect(parseRef(null)).toBeNull();
    // baseline.py emits ref="" for a repertoire segment with no open rec.
    expect(canLaunchRef("")).toBe(false);
  });
});
