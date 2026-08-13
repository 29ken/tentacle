import { describe, expect, it } from "vitest";
import { currentStep, recommendations, weakestDrillableSkill } from "./recommend.ts";
import { ROUTINES, stepKey } from "./routines.ts";
import type { PracticeRun } from "../state/history.ts";

const VIOLIN = [
  { name: "G3", midi: 55 },
  { name: "D4", midi: 62 },
  { name: "A4", midi: 69 },
  { name: "E5", midi: 76 },
];

/** A cleared run of a routine step — the only thing that advances the progression. */
const clears = (step: Parameters<typeof stepKey>[0]): PracticeRun =>
  ({ key: stepKey(step), overall: 92 }) as PracticeRun;

const base = {
  runs: [] as PracticeRun[],
  ladderActive: false,
  ladderCleared: [] as string[],
  strings: VIOLIN,
};

describe("recommendations", () => {
  it("always offers a next step", () => {
    const rows = recommendations({ ...base, runs: [{ key: "scale:whatever", overall: 50 } as PracticeRun] });
    expect(rows.some((r) => r.kind === "next")).toBe(true);
  });

  it("offers one exercise per row — a sheet never mixes kinds of fundamentals", () => {
    const rows = recommendations({ ...base, weakestSkill: "shifting" });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.exercise.family).toBeTruthy();
  });

  it("hands a ladder player their own rung, and nothing else", () => {
    const rows = recommendations({ ...base, ladderActive: true });
    // ONE row: offering a scale to someone the ladder exists for would undo the ladder.
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe("Start here");
    expect(rows[0].exercise.family).toBe("foundation");
    // The ladder lives on D for every bowed instrument (see practice/foundation.ts).
    expect(rows[0].exercise.rootName).toBe("D");
    expect(rows[0].exercise.startOctave).toBe(4); // violin's D string
  });

  it("never shows the same exercise twice under two names", () => {
    // A brand-new player used to get "Start here: A Major" AND "Next up: A Major".
    for (const input of [base, { ...base, runs: [clears(ROUTINES[0].steps[0])] }]) {
      const keys = recommendations(input).map((r) => JSON.stringify(r.exercise));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("keeps every row's reason to one short line", () => {
    for (const row of recommendations({ ...base, weakestSkill: "shifting" })) {
      expect(row.why.length).toBeLessThanOrEqual(48);
    }
  });

  it("stops handing out rungs once the ladder is finished", () => {
    const cleared = ["open-d", "first-finger", "three-fingers", "hot-cross-buns", "four-fingers", "octave-run"];
    const rows = recommendations({ ...base, ladderActive: true, ladderCleared: cleared });
    // The ladder is behind them — they have earned the scale everything else assumes.
    expect(rows.some((r) => r.exercise.family === "foundation")).toBe(false);
  });

  it("drops the beginner row entirely once there is history to go on", () => {
    const rows = recommendations({ ...base, runs: [{ key: "scale:A Major", overall: 70 } as PracticeRun] });
    expect(rows.some((r) => r.kind === "start")).toBe(false);
  });

  it("calls the progression's first step 'Start here' when there is no history", () => {
    const rows = recommendations(base);
    expect(rows[0].kind).toBe("start");
    expect(rows[0].label).toBe("Start here");
    // …and does not ALSO list it as the next step.
    expect(rows.some((r) => r.kind === "next")).toBe(false);
  });

  it("advances the next step as routine steps clear", () => {
    const level1 = ROUTINES[0];
    const rows = recommendations({ ...base, runs: [clears(level1.steps[0])] });
    expect(rows.find((r) => r.kind === "next")?.detail).not.toBe("");
    expect(currentStep([clears(level1.steps[0])]).step).toEqual(level1.steps[1]);
  });

  it("names every row in two words or fewer", () => {
    const rows = recommendations({ ...base, weakestSkill: "shifting" });
    for (const row of rows) expect(row.label.split(" ").length).toBeLessThanOrEqual(2);
  });

  it("drills the weakest skill in the key they are already working in", () => {
    const rows = recommendations({ ...base, weakestSkill: "string_crossing" });
    const weak = rows.find((r) => r.kind === "weak");
    expect(weak?.exercise.family).toBe("stringCrossing");
    expect(weak?.exercise.rootName).toBe(currentStep([]).step.rootName);
    expect(weak?.detail).toContain("string crossing");
  });

  it("says nothing about a skill no generator drills", () => {
    const rows = recommendations({ ...base, weakestSkill: "bow_control" });
    expect(rows.some((r) => r.kind === "weak")).toBe(false);
  });
});

describe("weakestDrillableSkill", () => {
  it("picks the lowest measured drillable skill", () => {
    expect(
      weakestDrillableSkill([
        { skill_id: "shifting", level: 60 },
        { skill_id: "double_stops", level: 41 },
        { skill_id: "intonation", level: 72 },
      ]),
    ).toBe("double_stops");
  });

  it("treats an unmeasured skill as unknown, not weak", () => {
    expect(
      weakestDrillableSkill([
        { skill_id: "shifting", level: null },
        { skill_id: "intonation", level: 80 },
      ]),
    ).toBe("intonation");
  });

  it("ignores skills no generator drills", () => {
    expect(weakestDrillableSkill([{ skill_id: "bow_control", level: 3 }])).toBeNull();
    expect(weakestDrillableSkill([])).toBeNull();
  });
});
