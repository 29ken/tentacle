/**
 * On-device intonation grading.
 *
 * Mirrors the server-side scoring thresholds (engine adapted from
 * 29ken/main-tentacles) so live, on-device feedback agrees with the graded
 * recording report: green ≤15 cents, yellow ≤35 cents, else red. Kept a little
 * looser than studio-strict — a violin has no frets and lives on expressive
 * slides/vibrato, so 10¢ is punishing. MUST stay in sync with the server's
 * GREEN_CENTS / YELLOW_CENTS / ZERO_CREDIT_CENTS (apps/server/app/scoring/scoring.py).
 */
import { centsBetween } from "../pitch/notes.ts";

export type Grade = "green" | "yellow" | "red";

export const GREEN_CENTS = 15;
export const YELLOW_CENTS = 35;
/** Cents error at which a note earns 0 pitch credit (server: ZERO_CREDIT_CENTS). */
export const ZERO_CREDIT_CENTS = 60;

// Expressive intonation (mirrors server scoring.py). Advanced players legitimately
// play SHARP — the majority of notes a touch, high notes more, and leading tones
// pulled toward their resolution. In expressive mode we forgive sharpness (never
// flatness) by the larger of a register allowance and the note's leading-tone
// allowance (carried per-note in the timeline as `expressiveBonus`).
export const EXPRESSIVE_SHARP_BONUS_LOW = 5;
export const EXPRESSIVE_SHARP_BONUS_HIGH = 15;
export const EXPRESSIVE_LOW_HZ = 392; // G4
export const EXPRESSIVE_HIGH_HZ = 880; // A5

function registerSharpBonus(targetHz: number): number {
  const frac = Math.max(0, Math.min(1, (targetHz - EXPRESSIVE_LOW_HZ) / (EXPRESSIVE_HIGH_HZ - EXPRESSIVE_LOW_HZ)));
  return EXPRESSIVE_SHARP_BONUS_LOW + frac * (EXPRESSIVE_SHARP_BONUS_HIGH - EXPRESSIVE_SHARP_BONUS_LOW);
}

/** How far off a note COUNTS after expressive sharp-leniency (true cents unchanged). */
export function effectiveAbsCents(
  cents: number,
  targetHz: number,
  expressive: boolean,
  noteBonus = 0,
): number {
  if (expressive && cents > 0) {
    const allowance = Math.max(noteBonus, registerSharpBonus(targetHz));
    return Math.max(0, cents - allowance);
  }
  return Math.abs(cents);
}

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

/**
 * Grade a cents deviation. With `targetHz` + `expressive`, applies expressive
 * sharp-leniency (register + leading-tone `noteBonus`); without, strict |cents|.
 */
export function gradeCents(
  cents: number,
  targetHz?: number,
  expressive = false,
  noteBonus = 0,
): Grade {
  const a = targetHz != null ? effectiveAbsCents(cents, targetHz, expressive, noteBonus) : Math.abs(cents);
  if (a <= GREEN_CENTS) return "green";
  if (a <= YELLOW_CENTS) return "yellow";
  return "red";
}

/** 0–100 closeness credit for a cents deviation (ZERO_CREDIT_CENTS = 0). */
export function centsCredit(
  cents: number,
  targetHz?: number,
  expressive = false,
  noteBonus = 0,
): number {
  const a = targetHz != null ? effectiveAbsCents(cents, targetHz, expressive, noteBonus) : Math.abs(cents);
  return Math.max(0, 100 * (1 - a / ZERO_CREDIT_CENTS));
}
