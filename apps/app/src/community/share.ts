/** Mapping a saved practice run (state/history.ts) onto a post attachment. */

import type { PostAttachment } from "../api/community.ts";
import type { PracticeRun } from "../state/history.ts";
import { takeProgress, type TakeProgress } from "./progress.ts";
import { appLocale } from "../i18n.ts";

/**
 * A run as a shareable take. Beyond the headline score this carries what the score
 * is MADE of — the note-grade breakdown and the tempo it was played at — because a
 * bare "88" is unreadable: 88 at 60bpm and 88 at 120bpm are different achievements,
 * and 30 green / 1 red reads very differently from 20 green / 11 yellow.
 *
 * No audio is attached, here or anywhere: the app grades on-device and the server
 * keeps no take recording, so there is nothing to send and nothing to moderate.
 *
 * Pass `history` to include same-passage progress (community/progress.ts) when the
 * piece has a take old enough to honestly compare against.
 */
export function runToAttachment(run: PracticeRun, history?: PracticeRun[]): PostAttachment {
  const progress = history ? takeProgress(history, run) : null;
  return {
    piece_title: run.title,
    score: Math.round(run.overall * 10) / 10,
    kind: run.kind,
    greens: run.grades.green,
    yellows: run.grades.yellow,
    reds: run.grades.red,
    ...(run.bpm != null ? { bpm: run.bpm } : {}),
    ...(progress ? { progress } : {}),
  };
}

/** Picker label: "Minuet in G · 88 · live · Jun 12". */
export function runLabel(run: PracticeRun): string {
  const date = new Date(run.date).toLocaleDateString(appLocale(), {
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

/**
 * The progress line for a shared take: "+14 vs 2 weeks ago · 9 takes". Built here
 * (not on the server) so the card renders numbers the server range-checked rather
 * than a sentence a client supplied — a progress post carries no free text at all.
 */
export function progressLabel(score: number | null, progress: TakeProgress): string {
  const parts: string[] = [];
  if (score != null) {
    const delta = Math.round(score - progress.prev_score);
    // Show the direction honestly, including a regression — the point of the feature
    // is real practice, and a share that can only ever go up is a highlight reel.
    const sign = delta > 0 ? "+" : "";
    parts.push(`${sign}${delta} vs ${relativeDay(progress.prev_at)}`);
  } else {
    parts.push(`vs ${Math.round(progress.prev_score)} on ${progress.prev_at}`);
  }
  parts.push(`${progress.takes} takes`);
  if (progress.measure != null && progress.measure_from != null && progress.measure_to != null) {
    parts.push(
      `measure ${progress.measure}: ${Math.round(progress.measure_from)} → ` +
        `${Math.round(progress.measure_to)}`,
    );
  }
  return parts.join(" · ");
}

/** "3 weeks ago" for a plain 'YYYY-MM-DD'. Coarser than timeago.ts on purpose: this
 *  spans weeks and months, where "18 days ago" is harder to read than "3 weeks ago". */
export function relativeDay(day: string, now: Date = new Date()): string {
  // CALENDAR days, not elapsed time: prev_at is a bare day (midnight), so measuring
  // against a `now` of 12:00 would round a take from yesterday up to "2 days ago".
  const then = new Date(`${day}T00:00:00`);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.max(0, Math.round((today.getTime() - then.getTime()) / 86_400_000));
  if (days <= 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}
