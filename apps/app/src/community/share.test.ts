import { describe, expect, it } from "vitest";
import type { PracticeRun } from "../state/history.ts";
import { progressLabel, relativeDay, runLabel, runToAttachment, scoreBand } from "./share.ts";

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
      bpm: 120,
    });
  });

  it("omits bpm when the take had no metronome", () => {
    expect(runToAttachment({ ...run, bpm: undefined })).not.toHaveProperty("bpm");
  });

  it("attaches same-passage progress only when history is passed and qualifies", () => {
    const older: PracticeRun = { ...run, id: "r0", date: "2026-05-20T09:30:00Z", overall: 74 };
    expect(runToAttachment(run, [run, older]).progress).toEqual({
      prev_score: 74,
      prev_at: "2026-05-20",
      takes: 2,
    });
    // Same history, but the run is shared without it — no comparison is claimed.
    expect(runToAttachment(run)).not.toHaveProperty("progress");
    // History with nothing old enough to compare against.
    expect(runToAttachment(run, [run])).not.toHaveProperty("progress");
  });
});

describe("progressLabel", () => {
  const progress = { prev_score: 74, prev_at: "2026-06-21", takes: 9 };

  it("leads with the signed delta, then the work behind it", () => {
    const label = progressLabel(88, progress);
    expect(label).toContain("+14 vs ");
    expect(label).toContain("9 takes");
  });

  it("does not hide a regression behind a plus sign", () => {
    expect(progressLabel(66, progress)).toContain("-8 vs ");
  });

  it("includes the measure movement when the takes carried one", () => {
    const label = progressLabel(88, {
      ...progress,
      measure: 12,
      measure_from: 58.4,
      measure_to: 76.2,
    });
    expect(label).toContain("measure 12: 58 → 76");
  });
});

describe("relativeDay", () => {
  const now = new Date("2026-07-18T12:00:00");

  it("coarsens as the gap grows", () => {
    expect(relativeDay("2026-07-17", now)).toBe("yesterday");
    expect(relativeDay("2026-07-10", now)).toBe("8 days ago");
    expect(relativeDay("2026-06-21", now)).toBe("4 weeks ago");
    expect(relativeDay("2026-03-18", now)).toBe("4 months ago");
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
