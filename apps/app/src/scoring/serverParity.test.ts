/**
 * Client/server GRADING PARITY.
 *
 * The live scorer and the server's deep report both produce a 0-100 `overall`, and both
 * land in the SAME history field — which feeds personal bests, tempo-ladder clears, quest
 * XP and badges. They MUST be the same number. They weren't: the live score had no rhythm
 * term at all, so a rhythmically sloppy but in-tune take scored up to 20 points higher
 * live than on the deep report.
 *
 * The `server*` helpers below are transcribed straight from
 * apps/server/app/scoring/scoring.py (build_report / timing_credit) and are deliberately
 * INDEPENDENT of the client implementation — that's the whole point. If someone changes
 * one side's constants or rounding, this fails.
 */
import { describe, expect, it } from "vitest";
import {
  TIMING_BAD_MS,
  TIMING_GOOD_MS,
  overallScore,
  round1,
  timingCredit,
} from "./grade.ts";

// --- transcribed from scoring.py -----------------------------------------------------
const SERVER_TIMING_GOOD_MS = 50; // scoring.py: TIMING_GOOD_MS
const SERVER_TIMING_BAD_MS = 250; // scoring.py: TIMING_BAD_MS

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
