// This line is the first thing a player reads after playing, and for a beginner
// it's the only part of the score that will look like progress for months. So
// the things worth pinning are: it compares against the right take, it never
// scolds, and a first go is never dressed up as a comparison.
import { describe, expect, it } from "vitest";

import type { PracticeRun } from "../state/history.ts";
import { bestBefore, improvement, isGain, previousTake } from "./improvement.ts";

const run = (over: Partial<PracticeRun> = {}): PracticeRun => ({
  id: "r1",
  key: "pdmx:twinkle",
  title: "Twinkle",
  date: "2026-08-10T10:00:00.000Z",
  kind: "live",
  overall: 50,
  grades: { green: 0, yellow: 0, red: 0, missing: 0 },
  ...over,
});

describe("previousTake", () => {
  it("takes the latest by DATE, not by array order", () => {
    // History is merged from storage and more than one device, so arrival order
    // is not chronological — trusting it would compare against the wrong take.
    const runs = [
      run({ id: "a", date: "2026-08-01T00:00:00Z", overall: 40 }),
      run({ id: "c", date: "2026-08-09T00:00:00Z", overall: 60 }),
      run({ id: "b", date: "2026-08-05T00:00:00Z", overall: 50 }),
    ];
    expect(previousTake(runs, "pdmx:twinkle")?.id).toBe("c");
  });

  it("only looks at the same piece", () => {
    const runs = [run({ id: "other", key: "pdmx:bach", overall: 90 })];
    expect(previousTake(runs, "pdmx:twinkle")).toBeNull();
  });

  it("excludes the take being reported on", () => {
    // The new run is already in history by the time the report renders; without
    // this it would compare against itself and always read "same".
    const runs = [run({ id: "new", overall: 70 })];
    expect(previousTake(runs, "pdmx:twinkle", "new")).toBeNull();
  });
});

describe("bestBefore", () => {
  it("is their high score on this piece, ignoring the current take", () => {
    const runs = [run({ id: "a", overall: 40 }), run({ id: "b", overall: 66 }), run({ id: "new", overall: 99 })];
    expect(bestBefore(runs, "pdmx:twinkle", "new")).toBe(66);
  });

  it("is null when they've never played it", () => {
    expect(bestBefore([], "pdmx:twinkle")).toBeNull();
  });
});

describe("improvement", () => {
  it("says it's a first go rather than inventing a comparison", () => {
    const i = improvement(41, [], "pdmx:twinkle");
    expect(i.kind).toBe("first");
    expect(i.previous).toBeNull();
    expect(i.label).toContain("First go");
  });

  it("names the gain against the last take", () => {
    // An earlier, higher take so this is a gain but NOT a personal best —
    // otherwise "best" correctly wins and this asserts nothing.
    const runs = [
      run({ id: "old", date: "2026-08-01T00:00:00Z", overall: 80 }),
      run({ id: "a", date: "2026-08-09T00:00:00Z", overall: 35 }),
    ];
    const i = improvement(41, runs, "pdmx:twinkle");
    expect(i.kind).toBe("up");
    expect(i.delta).toBe(6);
    expect(i.label).toBe("6 better than your last go");
  });

  it("is generous about a dip and strict about a gain", () => {
    // Take-to-take variance is easily five points, so a small drop is not a
    // decline; and a +2 nobody can feel isn't worth announcing as progress.
    const prev = (n: number) => [
      run({ id: "old", date: "2026-08-01T00:00:00Z", overall: 100 }), // keeps "best" away
      run({ id: "a", date: "2026-08-09T00:00:00Z", overall: n }),
    ];
    expect(improvement(45, prev(50), "pdmx:twinkle").kind).toBe("same"); // -5
    expect(improvement(44, prev(50), "pdmx:twinkle").kind).toBe("down"); // -6
    expect(improvement(52, prev(50), "pdmx:twinkle").kind).toBe("same"); // +2
    expect(improvement(53, prev(50), "pdmx:twinkle").kind).toBe("up"); // +3
  });

  it("lets an all-time best beat the band", () => {
    // +2 would normally read as "same", but beating everything they have ever
    // played on this piece is a new fact and stays worth saying.
    const runs = [run({ id: "a", overall: 70 })];
    const i = improvement(72, runs, "pdmx:twinkle");
    expect(i.kind).toBe("best");
    expect(i.delta).toBe(2);
  });

  it("calls out a personal best ahead of the plain comparison", () => {
    const runs = [
      run({ id: "a", date: "2026-08-01T00:00:00Z", overall: 70 }),
      run({ id: "b", date: "2026-08-09T00:00:00Z", overall: 60 }),
    ];
    // Better than the last go (60) AND better than the best ever (70).
    const i = improvement(75, runs, "pdmx:twinkle");
    expect(i.kind).toBe("best");
    expect(i.label).toBe("Your best on this yet");
  });

  it("does NOT claim a best when they've only beaten the last go", () => {
    const runs = [
      run({ id: "a", date: "2026-08-01T00:00:00Z", overall: 80 }),
      run({ id: "b", date: "2026-08-09T00:00:00Z", overall: 50 }),
    ];
    const i = improvement(60, runs, "pdmx:twinkle");
    expect(i.kind).toBe("up");
  });

  it("says 'same' in words when nothing meaningful moved", () => {
    const runs = [
      run({ id: "old", date: "2026-08-01T00:00:00Z", overall: 100 }),
      run({ id: "a", date: "2026-08-09T00:00:00Z", overall: 50 }),
    ];
    expect(improvement(50, runs, "pdmx:twinkle").label).toBe("Same as your last go");
  });

  it("states a dip as a fact about the take, never about the player", () => {
    // Beginners need several goes to beat themselves. A score that scolds them
    // for it is how they stop opening the app.
    const runs = [run({ id: "a", overall: 60 })];
    const i = improvement(50, runs, "pdmx:twinkle");
    expect(i.kind).toBe("down");
    expect(i.label).toBe("Your last go was 10 higher");
    expect(i.label).not.toMatch(/worse|bad|failed|dropped/i);
  });

  it("only colours a genuine gain", () => {
    expect(isGain("best")).toBe(true);
    expect(isGain("up")).toBe(true);
    expect(isGain("down")).toBe(false);
    expect(isGain("same")).toBe(false);
    expect(isGain("first")).toBe(false);
  });

  it("rounds the delta rather than showing a fraction of a point", () => {
    const runs = [run({ id: "a", overall: 40.4 })];
    expect(improvement(46.9, runs, "pdmx:twinkle").delta).toBe(7);
  });

  it("compares within the piece a beginner is actually on", () => {
    // A scale and a piece are different keys; mixing them would compare a
    // student's scale against their concerto.
    const runs = [run({ id: "scale", key: "scale:D major", overall: 90 })];
    expect(improvement(45, runs, "pdmx:twinkle").kind).toBe("first");
  });
});
