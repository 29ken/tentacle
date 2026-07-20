import { describe, expect, it } from "vitest";

import type { StudentExperimentStatus } from "../api/student";
import {
  EXPERIMENT_CADENCE_NOTE,
  experimentProgress,
  experimentQuestion,
  experimentsToShow,
  outcomeLabel,
} from "./experiments";

function exp(over: Partial<StudentExperimentStatus> = {}): StudentExperimentStatus {
  return {
    id: "tuner_warmup",
    label: "Intonation",
    outcome: "pitch",
    question: "whether tuner warm-ups improve your intonation",
    days_with: 0,
    days_without: 0,
    needed_per_arm: 4,
    running: true,
    ...over,
  };
}

describe("experimentProgress", () => {
  it("says how to enroll when nothing has been enrolled yet", () => {
    expect(experimentProgress(exp())).toContain("No days enrolled yet");
  });

  it("reports enrolled days per arm and the evidence bar", () => {
    const line = experimentProgress(exp({ days_with: 5, days_without: 3 }));
    expect(line).toContain("8 days enrolled");
    expect(line).toContain("(5 with, 3 without)");
    expect(line).toContain("at least 4 graded days per side");
  });

  it("uses the singular for a single enrolled day", () => {
    expect(experimentProgress(exp({ days_with: 1 }))).toContain("1 day enrolled");
    expect(experimentProgress(exp({ days_with: 1 }))).not.toContain("1 days");
  });

  it("never leaks an interim result, even if the server sends one", () => {
    // The server is not supposed to send a running delta at all; if a future
    // one does, this surface must still not show it. Interim results make the
    // student practise toward the arm they're rooting for and kill the trial.
    const leaky = { ...exp({ days_with: 6, days_without: 6 }), delta: 7.5, mean_with: 81 };
    const line = experimentProgress(leaky as StudentExperimentStatus);
    for (const forbidden of ["7.5", "81", "ahead", "better", "so far", "+"]) {
      expect(line).not.toContain(forbidden);
    }
  });
});

describe("experimentQuestion", () => {
  it("uses the server's phrasing so each experiment speaks for itself", () => {
    expect(experimentQuestion(exp({ question: "whether a planned break helps" }))).toBe(
      "whether a planned break helps",
    );
  });

  it("falls back to the tuner phrasing on servers without `question`", () => {
    const old = { ...exp() };
    delete old.question;
    expect(experimentQuestion(old)).toBe("whether tuner warm-ups improve your intonation");
  });

  it("describes an outcome as enrolment, never as a finding", () => {
    const text = experimentQuestion(exp()) + " " + experimentProgress(exp({ days_with: 4 }));
    expect(text).not.toMatch(/improved|helped|works for you|proven/i);
  });
});

describe("outcomeLabel", () => {
  it("maps graded-summary keys to plain words", () => {
    expect(outcomeLabel("pitch")).toBe("intonation");
    expect(outcomeLabel("overall")).toBe("overall score");
  });

  it("passes an unknown key straight through rather than guessing", () => {
    expect(outcomeLabel("bow_angle")).toBe("bow_angle");
  });
});

describe("experimentsToShow", () => {
  it("puts the running experiment first and keeps retired ones", () => {
    const retired = exp({ id: "tuner_warmup", running: false, days_with: 30, days_without: 31 });
    const live = exp({ id: "planned_break", running: true, days_with: 2, days_without: 1 });
    expect(experimentsToShow({ experiments: [retired, live] }).map((e) => e.id)).toEqual([
      "planned_break",
      "tuner_warmup",
    ]);
  });

  it("falls back to the single `experiment` from a pre-queue server", () => {
    expect(experimentsToShow({ experiment: exp() }).map((e) => e.id)).toEqual(["tuner_warmup"]);
  });

  it("shows nothing once the queue is exhausted", () => {
    expect(experimentsToShow({ experiments: [] })).toEqual([]);
    expect(experimentsToShow({})).toEqual([]);
  });

  it("does not mutate the model's array", () => {
    const list = [exp({ id: "a", running: false }), exp({ id: "b", running: true })];
    experimentsToShow({ experiments: list });
    expect(list.map((e) => e.id)).toEqual(["a", "b"]);
  });
});

describe("EXPERIMENT_CADENCE_NOTE", () => {
  it("is honest that one trial runs at a time and answers take months", () => {
    expect(EXPERIMENT_CADENCE_NOTE).toMatch(/one experiment at a time/);
    expect(EXPERIMENT_CADENCE_NOTE).toMatch(/one or two\s+a year/);
    expect(EXPERIMENT_CADENCE_NOTE).toMatch(/no peeking/i);
  });
});
