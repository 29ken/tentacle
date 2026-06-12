/** Mapping a saved practice run (state/history.ts) onto a post attachment. */

import type { PostAttachment } from "../api/community.ts";
import type { PracticeRun } from "../state/history.ts";

export function runToAttachment(run: PracticeRun): PostAttachment {
  return {
    piece_title: run.title,
    score: Math.round(run.overall * 10) / 10,
    kind: run.kind,
    greens: run.grades.green,
    yellows: run.grades.yellow,
    reds: run.grades.red,
  };
}

/** Picker label: "Minuet in G · 88 · live · Jun 12". */
export function runLabel(run: PracticeRun): string {
  const date = new Date(run.date).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  return `${run.title} · ${Math.round(run.overall)} · ${run.kind} · ${date}`;
}

/** Grade band for a 0-100 score — matches the app's green/yellow/red chips. */
export function scoreBand(score: number): "green" | "yellow" | "red" {
  if (score >= 85) return "green";
  if (score >= 70) return "yellow";
  return "red";
}
