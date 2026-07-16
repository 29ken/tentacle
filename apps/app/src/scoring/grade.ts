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

/** Onset error at/below which a note is perfectly in time (server: TIMING_GOOD_MS). */
export const TIMING_GOOD_MS = 50;
/** Onset error at/above which a note earns 0 rhythm credit (server: TIMING_BAD_MS). */
export const TIMING_BAD_MS = 250;

/**
 * 0-100 rhythm credit for one note's onset error (ms). Mirrors the server's
 * `timing_credit()` (scoring.py) exactly — see `overallScore` for why that matters.
 */
export function timingCredit(msOff: number): number {
  const t = Math.abs(msOff);
  if (t <= TIMING_GOOD_MS) return 100;
  if (t >= TIMING_BAD_MS) return 0;
  return 100 * (1 - (t - TIMING_GOOD_MS) / (TIMING_BAD_MS - TIMING_GOOD_MS));
}

/** One decimal place — the server rounds at each step, so we must too (see overallScore). */
export const round1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * The take's overall score, 0-100. THE one formula — the server computes the same number
 * in `build_report` (scoring.py) and BOTH write to the same `overall` field, which drives
 * personal bests, tempo-ladder clears, quest XP and badges.
 *
 * The live scorer used to return the pitch part ALONE — no rhythm term at all — so a take
 * with clean intonation and sloppy rhythm scored up to 20 points higher live than on the
 * deep report, on the same scale.
 *
 * `pitchPart` = pitch_score × completeness, and `rhythm` = mean timing credit (null when
 * no onset was measurable). Both must ALREADY be rounded to 1dp, because the server rounds
 * them before combining — rounding only at the end would drift by up to 0.1.
 */
/** Overall = PITCH_WEIGHT·pitch + RHYTHM_WEIGHT·rhythm (server: build_report). */
export const PITCH_WEIGHT = 0.8;
export const RHYTHM_WEIGHT = 0.2;

export function overallScore(pitchPart: number, rhythm: number | null): number {
  return round1(rhythm == null ? pitchPart : PITCH_WEIGHT * pitchPart + RHYTHM_WEIGHT * rhythm);
}

/**
 * Skill level → intonation strictness. Chosen at onboarding, overridable in
 * Settings (see state/useSkillLevel). Tighter bands challenge advanced players
 * and discriminate a few cents; looser bands build a beginner's confidence.
 * Only the green/yellow *grade colours* scale with level here — the numeric
 * closeness credit (ZERO_CREDIT_CENTS) stays level-agnostic for now.
 */
export type SkillLevel = "beginner" | "intermediate" | "advanced";

/** Green/yellow cent thresholds: within `green` = excellent, within `yellow` = ok, else red. */
export interface Bands {
  green: number;
  yellow: number;
}

/** The historical level-agnostic bands — also the default until a level is set,
 *  so an existing user's grades don't shift on upgrade. */
export const DEFAULT_BANDS: Bands = { green: GREEN_CENTS, yellow: YELLOW_CENTS };

export const LEVEL_BANDS: Record<SkillLevel, Bands> = {
  beginner: { green: 20, yellow: 40 },
  intermediate: { green: 12, yellow: 30 },
  advanced: { green: 6, yellow: 18 },
};

/** Bands for a level; null/undefined (unset) keeps DEFAULT_BANDS (15/35). */
export function bandsForLevel(level: SkillLevel | null | undefined): Bands {
  return level ? LEVEL_BANDS[level] : DEFAULT_BANDS;
}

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
  bands: Bands = DEFAULT_BANDS,
): Grade {
  const a = targetHz != null ? effectiveAbsCents(cents, targetHz, expressive, noteBonus) : Math.abs(cents);
  if (a <= bands.green) return "green";
  if (a <= bands.yellow) return "yellow";
  return "red";
}

/** Bump when grading SEMANTICS change in a way the knobs below can't express
 *  (new formula, new credit curve) — it feeds the hash, so old stamps segment out. */
export const GRADER_VERSION = 1;

/**
 * Version + content-hash of the EFFECTIVE grader config: every knob that shaped
 * this score (bands, tolerances, weights, expressive allowances). Stamped onto
 * stored PracticeRuns so results stay tied to the config that produced them —
 * a grader change means a new hash, letting history segment or invalidate old
 * scores instead of comparing apples to oranges. The expressive allowance
 * constants only count when expressive mode was on (off, they can't affect the
 * score, so tweaking them must not dirty strict-mode stamps).
 */
export function graderStamp(
  bands: Bands = DEFAULT_BANDS,
  expressive = false,
): { graderVersion: number; graderHash: string } {
  const cfg = {
    v: GRADER_VERSION,
    bands: [bands.green, bands.yellow],
    zeroCredit: ZERO_CREDIT_CENTS,
    timing: [TIMING_GOOD_MS, TIMING_BAD_MS],
    weights: [PITCH_WEIGHT, RHYTHM_WEIGHT],
    expressive: expressive
      ? [EXPRESSIVE_SHARP_BONUS_LOW, EXPRESSIVE_SHARP_BONUS_HIGH, EXPRESSIVE_LOW_HZ, EXPRESSIVE_HIGH_HZ]
      : false,
  };
  // ponytail: FNV-1a 32-bit — a segmentation id, not crypto; swap in SHA-256 if collisions ever matter.
  const s = JSON.stringify(cfg);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return { graderVersion: GRADER_VERSION, graderHash: (h >>> 0).toString(16).padStart(8, "0") };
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
