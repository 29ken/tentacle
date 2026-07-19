import { describe, expect, it } from "vitest";
import { DEFAULT_BANDS, graderStamp } from "../scoring/grade.ts";
import type { MeasureDelta, PracticeRun } from "../state/history.ts";
import {
  PROGRESS_MIN_SPAN_DAYS,
  headlineDelta,
  sameGrader,
  takeProgress,
  type TakeProgress,
} from "./progress.ts";

/** Real stamps, so these cases stay pinned to what actually moves the hash. */
function stamp(mode: "strict" | "expressive"): Partial<PracticeRun> {
  return graderStamp(DEFAULT_BANDS, mode === "expressive");
}

function run(
  id: string,
  date: string,
  overall: number,
  extra: Partial<PracticeRun> = {},
): PracticeRun {
  return {
    id,
    key: "builtin:minuet_g",
    title: "Minuet in G",
    date,
    kind: "live",
    overall,
    grades: { green: 30, yellow: 4, red: 1, missing: 0 },
    ...extra,
  };
}

/** A run carrying the server's weakest-measure analysis, which measureDiff reads. */
function graded(
  id: string,
  date: string,
  overall: number,
  weakest: { measure: number; score: number }[],
): PracticeRun {
  return run(id, date, overall, {
    kind: "upload",
    // Only weakest_measures is read here; the rest of ReportAnalysis is irrelevant.
    detail: { notes: [], analysis: { weakest_measures: weakest } as never },
  });
}

describe("takeProgress", () => {
  it("compares against the newest take that is old enough", () => {
    const shared = run("now", "2026-07-18T10:00:00Z", 88);
    const history = [
      shared,
      run("recent", "2026-07-17T10:00:00Z", 86), // yesterday — too close to be progress
      run("week", "2026-07-04T10:00:00Z", 74), // the honest baseline
      run("old", "2026-02-01T10:00:00Z", 41), // flattering, but not what we claim
    ];
    expect(takeProgress(history, shared)).toEqual<TakeProgress>({
      prev_score: 74,
      prev_at: "2026-07-04",
      takes: 3,
    });
  });

  it("returns null for a first take, and for one with no take old enough", () => {
    const first = run("a", "2026-07-18T10:00:00Z", 61);
    expect(takeProgress([first], first)).toBeNull();

    const sameWeek = run("b", "2026-07-15T10:00:00Z", 55);
    expect(takeProgress([first, sameWeek], first)).toBeNull();
  });

  it("ignores a baseline older than the max span", () => {
    const shared = run("now", "2026-07-18T10:00:00Z", 88);
    const ancient = run("then", "2024-01-01T10:00:00Z", 30);
    expect(takeProgress([shared, ancient], shared)).toBeNull();
  });

  it("only compares a piece with itself, by key rather than title", () => {
    const shared = run("now", "2026-07-18T10:00:00Z", 88);
    const otherPiece = run("other", "2026-06-01T10:00:00Z", 40, {
      key: "builtin:gavotte",
      title: "Minuet in G", // same display title, different piece
    });
    expect(takeProgress([shared, otherPiece], shared)).toBeNull();
  });

  it("attaches the measure that moved most between exactly those two takes", () => {
    const shared = graded("now", "2026-07-18T10:00:00Z", 88, [
      { measure: 12, score: 76 },
      { measure: 20, score: 70 },
    ]);
    const base = graded("base", "2026-07-04T10:00:00Z", 74, [
      { measure: 12, score: 58 },
      { measure: 20, score: 68 },
    ]);
    expect(takeProgress([shared, base], shared)).toEqual<TakeProgress>({
      prev_score: 74,
      prev_at: "2026-07-04",
      takes: 2,
      measure: 12,
      measure_from: 58,
      measure_to: 76,
    });
  });

  it("rounds the baseline score the way the shared score is rounded", () => {
    const shared = run("now", "2026-07-18T10:00:00Z", 88);
    const base = run("base", "2026-07-04T10:00:00Z", 74.46);
    expect(takeProgress([shared, base], shared)?.prev_score).toBe(74.5);
  });

  it("treats a take exactly at the minimum span as eligible", () => {
    const shared = run("now", "2026-07-18T10:00:00Z", 88);
    const edge = run("edge", "2026-07-11T10:00:00Z", 74);
    expect(PROGRESS_MIN_SPAN_DAYS).toBe(7); // the boundary this case pins
    expect(takeProgress([shared, edge], shared)?.prev_at).toBe("2026-07-11");
  });

  it("skips a baseline graded by a different config, and falls back to a matching one", () => {
    // The player ticked "expressive intonation" on today's take, which changes the
    // stamp: the +14 against 'strict' is the checkbox, not practice.
    const shared = run("now", "2026-07-18T10:00:00Z", 88, { ...stamp("expressive") });
    const strict = run("strict", "2026-07-10T10:00:00Z", 74, { ...stamp("strict") });
    const alsoExpressive = run("exp", "2026-07-04T10:00:00Z", 85, { ...stamp("expressive") });

    expect(takeProgress([shared, strict], shared)).toBeNull();
    // With a same-config take available it is used, even though it is older and the
    // delta it yields is far less flattering.
    expect(takeProgress([shared, strict, alsoExpressive], shared)?.prev_at).toBe("2026-07-04");
  });

  it("compares two unstamped runs, but never a stamped run against an unstamped one", () => {
    const legacy = run("legacy", "2026-07-04T10:00:00Z", 74); // recorded before stamping
    const unstamped = run("now", "2026-07-18T10:00:00Z", 88);
    expect(takeProgress([unstamped, legacy], unstamped)?.prev_at).toBe("2026-07-04");

    const stamped = run("now", "2026-07-18T10:00:00Z", 88, { ...stamp("strict") });
    expect(takeProgress([stamped, legacy], stamped)).toBeNull();
  });

  it("still counts every take in the window, including ones graded differently", () => {
    // The count is work done, not a score claim — takes under another config were
    // really played, so dropping them would understate the practice.
    const shared = run("now", "2026-07-18T10:00:00Z", 88, { ...stamp("strict") });
    const base = run("base", "2026-07-04T10:00:00Z", 74, { ...stamp("strict") });
    const middle = run("mid", "2026-07-09T10:00:00Z", 80, { ...stamp("expressive") });
    expect(takeProgress([shared, middle, base], shared)?.takes).toBe(3);
  });
});

describe("sameGrader", () => {
  const stamped = (id: string, s: Partial<PracticeRun>) =>
    run(id, "2026-07-18T10:00:00Z", 80, s);

  it("matches on version and hash together", () => {
    expect(sameGrader(stamped("a", stamp("strict")), stamped("b", stamp("strict")))).toBe(true);
    expect(sameGrader(stamped("a", stamp("strict")), stamped("b", stamp("expressive")))).toBe(
      false,
    );
    // Same knobs, bumped GRADER_VERSION: semantics changed, so the scores don't compare.
    expect(
      sameGrader(
        stamped("a", { graderVersion: 1, graderHash: "aaaa1111" }),
        stamped("b", { graderVersion: 2, graderHash: "aaaa1111" }),
      ),
    ).toBe(false);
  });
});

describe("headlineDelta", () => {
  const d = (measure: number, from: number | null, to: number | null): MeasureDelta => ({
    measure,
    kind: "improved",
    from,
    to,
  });

  it("picks the biggest movement", () => {
    expect(headlineDelta([d(3, 60, 66), d(12, 58, 76)])?.measure).toBe(12);
  });

  it("reports a slip when the slip is the biggest movement — progress posts stay honest", () => {
    const slipped = headlineDelta([d(3, 60, 64), d(12, 80, 55)]);
    expect(slipped?.measure).toBe(12);
    expect(slipped?.to).toBe(55);
  });

  it("breaks a tie toward the improvement", () => {
    expect(headlineDelta([d(3, 80, 70), d(12, 58, 68)])?.measure).toBe(12);
  });

  it("skips cleared/new measures, which have no second endpoint to render", () => {
    expect(headlineDelta([d(3, 60, null), d(12, null, 70)])).toBeNull();
  });

  it("returns null for no movement at all", () => {
    expect(headlineDelta([])).toBeNull();
  });
});
