import { describe, expect, it } from "vitest";
import { runId, type PracticeRun } from "../state/history.ts";
import { rootByName, SCALE_TYPES } from "./scales.ts";
import { ROUTINE_CLEAR, ROUTINES, routineProgress, stepKey, stepTitle } from "./routines.ts";

function run(key: string, overall: number): PracticeRun {
  const date = "2026-06-12T10:00:00.000Z";
  return {
    id: runId(date, key, overall),
    key,
    title: key,
    date,
    kind: "live",
    overall,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
  };
}

describe("routines catalog", () => {
  it("every step resolves to a real root and scale type, and keys like the engine", () => {
    for (const r of ROUTINES) {
      for (const st of r.steps) {
        expect(SCALE_TYPES.some((t) => t.id === st.typeId)).toBe(true);
        expect(rootByName(st.rootName).name).toBe(st.rootName); // typo guard
        expect(stepKey(st).startsWith("scale:")).toBe(true);
        expect(stepTitle(st)).toContain(st.rootName);
      }
    }
  });
});

describe("routineProgress", () => {
  const level1 = ROUTINES[0];

  it("clears a step at ROUTINE_CLEAR and points at the first uncleared one", () => {
    const p = routineProgress(level1, [
      run(stepKey(level1.steps[0]), ROUTINE_CLEAR),
      run(stepKey(level1.steps[1]), ROUTINE_CLEAR - 1), // close is not cleared
    ]);
    expect(p.cleared[0]).toBe(true);
    expect(p.cleared[1]).toBe(false);
    expect(p.next).toBe(1);
    expect(p.done).toBe(false);
  });

  it("is done when every step cleared", () => {
    const p = routineProgress(
      level1,
      level1.steps.map((st) => run(stepKey(st), 90)),
    );
    expect(p.done).toBe(true);
    expect(p.next).toBe(-1);
  });
});
