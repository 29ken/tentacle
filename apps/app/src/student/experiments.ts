/**
 * How the running n-of-1 experiment is described to the student.
 *
 * Split out of StudentProfileView because the wording carries the guarantees,
 * not just the layout, and those are worth pinning with tests:
 *
 *  - **Never an interim result.** These lines report enrolled days and the
 *    evidence bar only. A half-run experiment whose student has been told
 *    "you're up 4 points so far" is no longer blind — they practise
 *    differently on the arm they're rooting for, and the trial is dead. The
 *    server never sends a running delta; this module never invents one.
 *  - **Never causal wording for enrolment.** "Enrolled" and "assigned"
 *    describe what Tentacle did, not what it found. The finding, if there
 *    ever is one, arrives as a hypothesis in "What Tentacle has noticed".
 *  - **Honest about cadence.** An experiment takes months, so the copy says
 *    what is still needed rather than implying an answer is near.
 */

import type { StudentExperimentStatus } from "../api/student";

/** Plain-language name for a graded-summary key, for servers that predate the
 *  `question` field (older servers only ever ran the tuner trial). */
const OUTCOME_LABELS: Record<string, string> = {
  pitch: "intonation",
  rhythm: "rhythm",
  overall: "overall score",
};

export function outcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? outcome;
}

/** "Testing whether …" — the question under test, in the student's words. */
export function experimentQuestion(exp: StudentExperimentStatus): string {
  return exp.question ?? `whether tuner warm-ups improve your ${outcomeLabel(exp.outcome)}`;
}

/**
 * Enrolment progress for one experiment. Days enrolled per arm and the bar —
 * deliberately no effect, direction, or "so far" of any kind.
 */
export function experimentProgress(exp: StudentExperimentStatus): string {
  const enrolled = exp.days_with + exp.days_without;
  if (enrolled === 0) {
    return "No days enrolled yet — opening Home on a practice day enrolls it.";
  }
  return (
    `${enrolled} day${enrolled === 1 ? "" : "s"} enrolled ` +
    `(${exp.days_with} with, ${exp.days_without} without); ` +
    `needs at least ${exp.needed_per_arm} graded days per side.`
  );
}

/**
 * The experiments to show, running one first, then retired ones oldest-first.
 * Falls back to the single `experiment` object so a client on a new build
 * talking to a pre-queue server still shows the trial it is enrolled in.
 */
export function experimentsToShow(model: {
  experiment?: StudentExperimentStatus;
  experiments?: StudentExperimentStatus[];
}): StudentExperimentStatus[] {
  const list = model.experiments ?? (model.experiment ? [model.experiment] : []);
  return [...list].sort((a, b) => Number(b.running ?? false) - Number(a.running ?? false));
}

/**
 * One line of expectation-setting, shown once under the experiment list.
 * Only ever shown when something is running: telling a student with no trial
 * that answers take months is noise, not honesty.
 */
export const EXPERIMENT_CADENCE_NOTE =
  "Tentacle runs one experiment at a time — parallel trials would confound each " +
  "other — and each takes months of practice days to answer, so expect one or two " +
  "a year. The result appears above once the evidence is in; no peeking at " +
  "half-run experiments.";
