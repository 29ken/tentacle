/**
 * Client/server GRADING PARITY.
 *
 * The live scorer and the server's deep report both produce a 0-100 `overall`, and both
 * land in the SAME history field — which feeds personal bests, tempo-ladder clears, quest
 * XP and badges. They MUST be the same number. They weren't: the live score had no rhythm
 * term at all, so a rhythmically sloppy but in-tune take scored up to 20 points higher
 * live than on the deep report.
 *
 * THE SERVER'S NUMBERS ARE READ FROM THE SERVER. They used to be retyped here as
 * literals, which quietly made this a client-drift test and nothing more: both sides of
 * every comparison were the client's own transcription, so a rhythm-tuning PR that moved
 * TIMING_BAD_MS in scoring.py — a live workstream — left this green while the two graders
 * walked apart again, straight back into the divergence the file exists to stop. The
 * constants below come out of apps/server/app/scoring/scoring.py itself, so it is the
 * SERVER changing that turns this red.
 *
 * The `server*` helpers are still transcriptions of scoring.py's build_report /
 * timing_credit ARITHMETIC, deliberately independent of the client implementation — that
 * half is the point of the comparison and can only be written out by hand.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  EXPRESSIVE_HIGH_HZ,
  EXPRESSIVE_LOW_HZ,
  EXPRESSIVE_SHARP_BONUS_HIGH,
  EXPRESSIVE_SHARP_BONUS_LOW,
  GREEN_CENTS,
  PITCH_WEIGHT,
  RHYTHM_WEIGHT,
  TIMING_BAD_MS,
  TIMING_GOOD_MS,
  YELLOW_CENTS,
  ZERO_CREDIT_CENTS,
  overallScore,
  round1,
  timingCredit,
} from "./grade.ts";

// --- read out of scoring.py ----------------------------------------------------------
// Eager, and with no try/catch: if the grader has moved, this file must FAIL rather than
// quietly stop comparing anything.
const SCORING_PY = readFileSync(
  fileURLToPath(new URL("../../../server/app/scoring/scoring.py", import.meta.url)),
  "utf8",
);

/** One `NAME = <number>` from scoring.py's constants block. */
function serverConst(name: string): number {
  const m = new RegExp(`^${name}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`, "m").exec(SCORING_PY);
  if (!m) throw new Error(`scoring.py no longer defines ${name} — parity can't be checked`);
  return Number(m[1]);
}

/** The weights build_report fuses the two halves with — written into the expression
 *  itself rather than named constants, so they are read from the expression. */
function serverWeights(): { pitch: number; rhythm: number } {
  const m =
    /completeness\s*\*\s*\(\s*([\d.]+)\s*\*\s*pitch_score\s*\+\s*([\d.]+)\s*\*\s*rhythm_score\s*\)/.exec(
      SCORING_PY,
    );
  if (!m) {
    throw new Error(
      "build_report's overall formula no longer has the shape this compares against — " +
        "re-read it and bring overallScore into line by hand",
    );
  }
  return { pitch: Number(m[1]), rhythm: Number(m[2]) };
}

const SERVER_TIMING_GOOD_MS = serverConst("TIMING_GOOD_MS");
const SERVER_TIMING_BAD_MS = serverConst("TIMING_BAD_MS");

function serverTimingCredit(t: number): number {
  const a = Math.abs(t);
  if (a <= SERVER_TIMING_GOOD_MS) return 100.0;
  if (a >= SERVER_TIMING_BAD_MS) return 0.0;
  return 100.0 * (1 - (a - SERVER_TIMING_GOOD_MS) / (SERVER_TIMING_BAD_MS - SERVER_TIMING_GOOD_MS));
}

/** scoring.py: rhythm_score, pitch_part, overall (note WHERE it rounds). */
function serverOverall(perNoteCredit: number[], timings: number[], nPlayable: number): number {
  const pitchScore = perNoteCredit.length
    ? round1(perNoteCredit.reduce((s, c) => s + c, 0) / perNoteCredit.length)
    : 0;
  const completeness = perNoteCredit.length / nPlayable;
  const rhythm = timings.length
    ? round1(timings.reduce((s, t) => s + serverTimingCredit(t), 0) / timings.length)
    : null;
  // v2: equal weights, completeness scaling the WHOLE result (scoring.py build_report).
  return round1(
    completeness * (rhythm == null ? pitchScore : 0.5 * pitchScore + 0.5 * rhythm),
  );
}

describe("client/server grading parity", () => {
  it("uses the server's timing thresholds", () => {
    expect(TIMING_GOOD_MS).toBe(SERVER_TIMING_GOOD_MS);
    expect(TIMING_BAD_MS).toBe(SERVER_TIMING_BAD_MS);
  });

  it("grades intonation off the server's own cent bands", () => {
    expect(GREEN_CENTS).toBe(serverConst("GREEN_CENTS"));
    expect(YELLOW_CENTS).toBe(serverConst("YELLOW_CENTS"));
    expect(ZERO_CREDIT_CENTS).toBe(serverConst("ZERO_CREDIT_CENTS"));
  });

  it("forgives expressive sharpness on the server's schedule", () => {
    expect(EXPRESSIVE_SHARP_BONUS_LOW).toBe(serverConst("EXPRESSIVE_SHARP_BONUS_LOW"));
    expect(EXPRESSIVE_SHARP_BONUS_HIGH).toBe(serverConst("EXPRESSIVE_SHARP_BONUS_HIGH"));
    expect(EXPRESSIVE_LOW_HZ).toBe(serverConst("EXPRESSIVE_LOW_HZ"));
    expect(EXPRESSIVE_HIGH_HZ).toBe(serverConst("EXPRESSIVE_HIGH_HZ"));
  });

  it("splits the mark between pitch and rhythm the way build_report does", () => {
    const w = serverWeights();
    expect(PITCH_WEIGHT).toBe(w.pitch);
    expect(RHYTHM_WEIGHT).toBe(w.rhythm);
  });

  it("timingCredit matches the server across the whole ramp (and is symmetric)", () => {
    for (let t = -400; t <= 400; t += 1) {
      expect(timingCredit(t)).toBeCloseTo(serverTimingCredit(t), 10);
    }
    expect(timingCredit(0)).toBe(100);
    expect(timingCredit(50)).toBe(100); // boundary: still perfect
    expect(timingCredit(250)).toBe(0); // boundary: no credit
    expect(timingCredit(150)).toBeCloseTo(50, 10); // midpoint of the ramp
    expect(timingCredit(-120)).toBe(timingCredit(120)); // early == late
  });

  it("overall matches the server across randomized takes", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

    for (let trial = 0; trial < 2000; trial++) {
      const nPlayable = 1 + Math.floor(rnd() * 40);
      const nHeard = Math.floor(rnd() * (nPlayable + 1)); // some notes missed
      const credits = Array.from({ length: nHeard }, () => rnd() * 100);
      const timings = Array.from({ length: Math.floor(rnd() * (nHeard + 1)) }, () =>
        (rnd() - 0.5) * 700,
      );

      const pitchScore = credits.length
        ? round1(credits.reduce((s, c) => s + c, 0) / credits.length)
        : 0;
      const completeness = credits.length / nPlayable;
      const rhythm = timings.length
        ? round1(timings.reduce((s, t) => s + timingCredit(t), 0) / timings.length)
        : null;

      expect(overallScore(pitchScore, rhythm, completeness)).toBe(
        serverOverall(credits, timings, nPlayable),
      );
    }
  });

  it("rhythm carries HALF the mark — timing is not a rounding error", () => {
    // Every note dead in tune (100 credit), all of them heard, but every onset 250ms out.
    const sloppy = overallScore(100, round1(timingCredit(250)), 1); // rhythm = 0
    const tight = overallScore(100, round1(timingCredit(0)), 1); // rhythm = 100
    expect(tight).toBe(100);
    expect(sloppy).toBe(50); // was 80 at the old 80/20 weighting
  });

  it("completeness scales the WHOLE result, not just the pitch half", () => {
    // Half the notes, each played perfectly and dead in time. Under equal
    // weights with completeness left inside the pitch term this would have
    // scored 75 — MORE than the 60 it scored at 80/20, which would have made
    // stopping halfway through a piece a scoring improvement.
    expect(overallScore(100, 100, 0.5)).toBe(50);
    // And with no measurable rhythm it still scales.
    expect(overallScore(100, null, 0.5)).toBe(50);
  });
});
