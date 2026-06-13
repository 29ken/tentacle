import { describe, expect, it } from "vitest";
import { comboState, isCleanRun, ON_FIRE_AT, CLEAN_MIN_NOTES } from "./combo.ts";
import type { LiveGrade, LiveNoteState } from "./useLiveScore.ts";

/** Build a note list from a compact grade sequence. `g` = green, `y` = yellow,
 *  `r` = red, `m` = missing, `.` = rest, `?` = not yet graded (null). */
function notes(seq: string): LiveNoteState[] {
  const map: Record<string, { grade: LiveGrade; isRest: boolean }> = {
    g: { grade: "green", isRest: false },
    y: { grade: "yellow", isRest: false },
    r: { grade: "red", isRest: false },
    m: { grade: "missing", isRest: false },
    ".": { grade: "rest", isRest: true },
    "?": { grade: null, isRest: false },
  };
  return [...seq].map((c) => {
    const { grade, isRest } = map[c];
    return {
      note: "A4",
      isRest,
      grade,
      cents: grade === "green" || grade === "yellow" || grade === "red" ? 0 : null,
      extentCents: null,
    };
  });
}

describe("comboState", () => {
  it("is zero for an empty / all-ungraded list", () => {
    expect(comboState([])).toEqual({ current: 0, best: 0, onFire: false });
    expect(comboState(notes("????"))).toEqual({ current: 0, best: 0, onFire: false });
  });

  it("counts a trailing run of greens as the live combo", () => {
    expect(comboState(notes("ggg"))).toMatchObject({ current: 3, best: 3 });
  });

  it("a yellow/red/missing breaks the run; greens after it start a new one", () => {
    // best stays at the longest run (4), current is the trailing run (2).
    expect(comboState(notes("ggggygg"))).toMatchObject({ current: 2, best: 4 });
    expect(comboState(notes("grg"))).toMatchObject({ current: 1, best: 1 });
    expect(comboState(notes("ggm"))).toMatchObject({ current: 0, best: 2 });
  });

  it("rests are neutral — they don't break a streak", () => {
    expect(comboState(notes("gg.gg"))).toMatchObject({ current: 4, best: 4 });
  });

  it("ungraded tail notes don't reset the streak (combo is at the frontier)", () => {
    expect(comboState(notes("ggg??"))).toMatchObject({ current: 3, best: 3 });
  });

  it("lights up on fire at the threshold", () => {
    expect(comboState(notes("g".repeat(ON_FIRE_AT - 1))).onFire).toBe(false);
    expect(comboState(notes("g".repeat(ON_FIRE_AT))).onFire).toBe(true);
  });
});

describe("isCleanRun", () => {
  it("true only when every played note is green and there are enough of them", () => {
    expect(isCleanRun(notes("g".repeat(CLEAN_MIN_NOTES)))).toBe(true);
    expect(isCleanRun(notes("gg.gg"))).toBe(true); // rests don't disqualify
  });

  it("false with any non-green played note", () => {
    expect(isCleanRun(notes("gggy"))).toBe(false);
    expect(isCleanRun(notes("gggm"))).toBe(false);
  });

  it("false when too short to mean it", () => {
    expect(isCleanRun(notes("gg"))).toBe(false);
    expect(isCleanRun(notes("g.g"))).toBe(false); // only 2 played notes
  });
});
