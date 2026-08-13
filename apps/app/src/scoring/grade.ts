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
 * `pitch` = mean cents-credit over the notes actually heard, `rhythm` = mean timing credit
 * (null when no onset was measurable), `completeness` = heard ÷ playable. pitch and rhythm
 * must ALREADY be rounded to 1dp, because the server rounds them before combining —
 * rounding only at the end would drift by up to 0.1.
 */
/**
 * Overall = completeness · (PITCH_WEIGHT·pitch + RHYTHM_WEIGHT·rhythm).
 *
 * EQUAL weights since v2. At 80/20 timing was very nearly a rounding error, which is
 * wrong for the instrument and wronger for an orchestra, where playing together IS the
 * skill. It also punished beginners hardest: intonation is their weakest axis and carried
 * almost the whole mark, so a student who was genuinely improving watched the number sit
 * still. Measured over the 21 real takes in the server's golden set, the change lifts takes
 * with weak intonation by ~10 points and moves clean ones by ~1.
 *
 * The other half of the fix is WHERE completeness applies. It used to multiply the pitch
 * term only, so under equal weights missing notes would suddenly cost half what they used
 * to: half a piece played perfectly would have scored 75, MORE than the 60 it scores today.
 * Scaling the whole result instead makes half a piece score 50 — which is what it is.
 */
export const PITCH_WEIGHT = 0.5;
export const RHYTHM_WEIGHT = 0.5;

export function overallScore(
  pitch: number,
  rhythm: number | null,
  completeness: number,
): number {
  const inner = rhythm == null ? pitch : PITCH_WEIGHT * pitch + RHYTHM_WEIGHT * rhythm;
  return round1(completeness * inner);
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

// --- Just-intonation double-stop grading (mirrors server scoring.py score_chord) ---
//
// A double stop is in tune when the INTERVAL between its voices is beatless (pure /
// just), independent of where the pair sits absolutely — so the upper voice is graded
// against its just size above the DETECTED bottom, and the pair's drift from concert
// pitch is graded separately on the anchor with a looser band. Kept in exact sync with
// the server's JUST_INTERVAL_OFFSET_CENTS / DRIFT_BAND_MULT so live agrees with the
// deep report. See apps/server/app/scoring/scoring.py.

/** Just size of each interval class minus its ET size, cents. Dissonant/unknown
 *  classes stay ET (0). Keyed by semitones mod 12. */
export const JUST_INTERVAL_OFFSET_CENTS: Record<number, number> = {
  0: 0, // unison
  3: 15.64, // minor 3rd (6:5) — wide of ET
  4: -13.69, // major 3rd (5:4) — narrow of ET
  5: -1.96, // perfect 4th (4:3)
  7: 1.96, // perfect 5th (3:2)
  8: 13.69, // minor 6th (8:5) — wide
  9: -15.64, // major 6th (5:3) — narrow
  12: 0, // octave
};

/** The anchor (lowest) voice is graded on DRIFT from concert pitch — a lesser fault
 *  than a beating interval — so it gets this multiple of the note band. */
export const DRIFT_BAND_MULT = 2.0;

/** Just size (cents) of an interval `semitones` above the reference: ET size plus the
 *  just offset for its class (dissonant/unknown classes keep ET). */
export function justIntervalCents(semitones: number): number {
  return semitones * 100 + (JUST_INTERVAL_OFFSET_CENTS[((semitones % 12) + 12) % 12] ?? 0);
}

/** Loosen bands by {@link DRIFT_BAND_MULT} for grading anchor drift. */
export function driftBands(bands: Bands): Bands {
  return { green: bands.green * DRIFT_BAND_MULT, yellow: bands.yellow * DRIFT_BAND_MULT };
}

/**
 * Per-voice cents for a detected double-stop reading, mirroring server `score_chord`.
 * `detectedHz`/`targetsHz` are low→high; a null detection (masked/absent voice) passes
 * through as null. The anchor (i=0) reports DRIFT from concert pitch; each upper voice
 * reports its INTERVAL against the just size above the DETECTED anchor — so a beatless
 * just third reads ~0¢ wherever the pair is placed, and an ET-wide third (which beats)
 * is penalised. When the anchor wasn't detected, upper voices fall back to absolute ET.
 * Grade the anchor with {@link driftBands} and the upper voices with the tight bands.
 */
export function chordVoiceCents(
  detectedHz: readonly (number | null)[],
  targetsHz: readonly number[],
): (number | null)[] {
  const detBottom = detectedHz[0] ?? null;
  const useJust = detBottom != null && targetsHz.length > 1;
  return detectedHz.map((det, i) => {
    if (det == null || targetsHz[i] == null) return null;
    if (i === 0) return centsBetween(det, targetsHz[0]); // anchor drift
    if (useJust) {
      const semis = Math.round((1200 * Math.log2(targetsHz[i] / targetsHz[0])) / 100);
      const justHz = detBottom * Math.pow(2, justIntervalCents(semis) / 1200);
      return centsBetween(det, justHz); // interval vs just
    }
    return centsBetween(det, targetsHz[i]); // ET fallback (anchor undetected)
  });
}

/** Bump when grading SEMANTICS change in a way the knobs below can't express
 *  (new formula, new credit curve) — it feeds the hash, so old stamps segment out. */
export const GRADER_VERSION = 2;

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
