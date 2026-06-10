/**
 * On-device intonation grading.
 *
 * Mirrors the server-side scoring thresholds (engine adapted from
 * 29ken/main-tentacles) so live, on-device feedback agrees with the graded
 * recording report: green ≤10 cents, yellow ≤25 cents, else red.
 */
import { centsBetween } from "../pitch/notes.ts";

export type Grade = "green" | "yellow" | "red";

export const GREEN_CENTS = 10;
export const YELLOW_CENTS = 25;

/** Signed cents from a detected pitch to a target. Optionally octave-invariant. */
export function centsToTarget(
  detectedHz: number,
  targetHz: number,
  octaveInvariant = true,
): number {
  const raw = centsBetween(detectedHz, targetHz);
  if (!octaveInvariant) return raw;
  // Fold into the nearest octave -> [-600, 600); being "in tune" is octave-free.
  // Note: JS % keeps the dividend's sign, so we force a positive modulo first
  // (unlike Python, where the server engine's plain % already wraps correctly).
  return (((raw + 600) % 1200) + 1200) % 1200 - 600;
}

/** Grade an absolute cents deviation. */
export function gradeCents(cents: number): Grade {
  const a = Math.abs(cents);
  if (a <= GREEN_CENTS) return "green";
  if (a <= YELLOW_CENTS) return "yellow";
  return "red";
}

/** 0–100 closeness credit for a cents deviation (50 cents = 0). */
export function centsCredit(cents: number): number {
  return Math.max(0, 100 * (1 - Math.abs(cents) / 50));
}
