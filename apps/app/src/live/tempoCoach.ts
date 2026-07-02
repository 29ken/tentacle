/**
 * Tempo trainer: the slow-down-and-climb loop, advised one rung at a time.
 * A cleared take (score ≥ TEMPO_CLEAR — the same bar History's tempo ladder
 * uses) earns a climb of one rung, capped at the score's own tempo (the
 * summit); a rough take drops a rung to stabilize; anything in between holds.
 * Pure — PlayAlong renders the advice and relaunches at the suggested bpm.
 */
import { TEMPO_CLEAR } from "../state/history.ts";

export const RUNG_STEP = 8; // bpm per rung — a step you can feel but land
export const RUNG_FLOOR = 40; // never advise below this; slower stops being music
export const ROUGH_SCORE = 70; // below this, consolidate slower before climbing

export interface TempoAdvice {
  kind: "climb" | "drop" | "hold" | "summit";
  /** The tempo to take the next run at (equals the current bpm for hold/summit). */
  bpm: number;
}

/** Next-rung advice after a finished take, or null when no tempo was attached. */
export function tempoAdvice(
  overall: number,
  bpm: number | null,
  scoreBpm: number | null,
): TempoAdvice | null {
  if (bpm == null) return null;
  if (overall >= TEMPO_CLEAR) {
    if (scoreBpm != null && bpm >= scoreBpm) return { kind: "summit", bpm };
    const next = bpm + RUNG_STEP;
    return { kind: "climb", bpm: scoreBpm != null ? Math.min(next, scoreBpm) : next };
  }
  if (overall < ROUGH_SCORE && bpm > RUNG_FLOOR) {
    return { kind: "drop", bpm: Math.max(RUNG_FLOOR, bpm - RUNG_STEP) };
  }
  return { kind: "hold", bpm };
}
