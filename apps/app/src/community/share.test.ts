import { describe, expect, it } from "vitest";
import type { PracticeRun } from "../state/history.ts";
import { runLabel, runToAttachment, scoreBand } from "./share.ts";

const run: PracticeRun = {
  id: "r1",
  key: "builtin:minuet_g",
  title: "Minuet in G",
  date: "2026-06-12T09:30:00Z",
  kind: "live",
  bpm: 120,
  a4: 442,
  overall: 88.46,
  grades: { green: 30, yellow: 4, red: 1, missing: 2 },
};

describe("runToAttachment", () => {
  it("maps a practice run onto the post's attachment fields", () => {
    expect(runToAttachment(run)).toEqual({
      piece_title: "Minuet in G",
      score: 88.5,
      kind: "live",
      greens: 30,
      yellows: 4,
      reds: 1,
    });
  });
});

describe("runLabel", () => {
  it("names the piece, score and kind", () => {
    const label = runLabel(run);
    expect(label).toContain("Minuet in G");
    expect(label).toContain("88");
    expect(label).toContain("live");
  });
});

describe("scoreBand", () => {
  it("matches the app's grade bands", () => {
    expect(scoreBand(92)).toBe("green");
    expect(scoreBand(85)).toBe("green");
    expect(scoreBand(84.9)).toBe("yellow");
    expect(scoreBand(70)).toBe("yellow");
    expect(scoreBand(69)).toBe("red");
  });
});
