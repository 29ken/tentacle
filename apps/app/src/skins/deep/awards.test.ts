import { describe, expect, it } from "vitest";
import type { PracticeRun } from "../../state/history.ts";
import {
  awardItems,
  pendingAwards,
  perfectWeeks,
  readyCount,
  syncAwards,
  weekOf,
  type AwardsState,
} from "./awards.ts";

function run(over: Partial<PracticeRun>): PracticeRun {
  return {
    id: Math.random().toString(36).slice(2),
    key: "pdmx:123",
    title: "Bourrée in G",
    date: "2026-08-01T10:00:00.000Z",
    kind: "score",
    overall: 92,
    grades: { green: 20, yellow: 4, red: 2, missing: 0 },
    ...over,
  } as PracticeRun;
}

function fresh(): AwardsState {
  return {
    initialized: "2026-08-01T00:00:00.000Z",
    first90: null,
    pieces: {},
    scales: {},
    weekCount: 0,
    lastWeek: null,
    collected: [],
  };
}

const NO_TOTALS = { daily: {}, lifetimeMs: 0 };

describe("honors engine", () => {
  it("cowrie: first clean take, once ever; junk takes never qualify", () => {
    let s = syncAwards(fresh(), [run({ overall: 89 })], NO_TOTALS, "2026-08-01");
    expect(s.first90).toBeNull();
    // three-note wonders don't count, whatever the score
    s = syncAwards(s, [run({ grades: { green: 5, yellow: 0, red: 0, missing: 0 } })], NO_TOTALS, "2026-08-01");
    expect(s.first90).toBeNull();
    s = syncAwards(s, [run({})], NO_TOTALS, "2026-08-01");
    expect(s.first90).not.toBeNull();
    expect(pendingAwards(s).some((d) => d.id === "first90")).toBe(true);
  });

  it("recital-ready needs two clean takes on DIFFERENT days", () => {
    // Local-time dates: "different days" means the PLAYER'S days (dayOf is
    // local), so the fixtures must be too or the test breaks by timezone.
    const local = (d: number, h: number) => new Date(2026, 7, d, h).toISOString();
    const day1 = [run({ date: local(1, 10) }), run({ date: local(1, 21) })];
    let s = syncAwards(fresh(), day1, NO_TOTALS, "2026-08-01");
    expect(readyCount(s)).toBe(0); // 20 retries in one evening stay one day
    s = syncAwards(s, [run({ date: local(2, 10) })], NO_TOTALS, "2026-08-02");
    expect(readyCount(s)).toBe(1);
    expect(pendingAwards(s).some((d) => d.id === "piece:pdmx:123")).toBe(true);
  });

  it("an award outlives the run that earned it (durable observations)", () => {
    let s = syncAwards(fresh(), [run({})], NO_TOTALS, "2026-08-01");
    // the run list resets (capped cache trimmed it) — the cowrie stays
    s = syncAwards(s, [], NO_TOTALS, "2026-08-02");
    expect(s.first90).not.toBeNull();
  });

  it("whale-fall counts distinct mastered scales, not repeats", () => {
    const takes = [
      run({ key: "scale:G Major", title: "G Major" }),
      run({ key: "scale:G Major", title: "G Major" }),
      run({ key: "scale:D Major", title: "D Major" }),
      run({ key: "scale:A Melodic minor", title: "A Melodic minor" }),
      run({ key: "scale:C Major broken 3rds", title: "C Major broken 3rds" }),
    ];
    const s = syncAwards(fresh(), takes, NO_TOTALS, "2026-08-01");
    expect(Object.keys(s.scales)).toHaveLength(4);
    expect(pendingAwards(s).some((d) => d.id === "fall4")).toBe(true);
    expect(pendingAwards(s).some((d) => d.id === "fall8")).toBe(false);
  });

  it("perfect weeks: complete Mon–Sun ≥15min each; the current week waits", () => {
    const daily: Record<string, number> = {};
    // 2026-07-27 is a Monday — a full perfect week
    for (let d = 27; d <= 31; d++) daily[`2026-07-${d}`] = 20 * 60000;
    daily["2026-08-01"] = 20 * 60000;
    daily["2026-08-02"] = 20 * 60000;
    // …and the current (incomplete) week
    daily["2026-08-03"] = 20 * 60000;
    expect(weekOf("2026-08-02")).toBe("2026-07-27");
    expect(perfectWeeks({ daily, lifetimeMs: 0 }, "2026-08-04")).toEqual(["2026-07-27"]);
    const s = syncAwards(fresh(), [], { daily, lifetimeMs: 0 }, "2026-08-04");
    expect(s.weekCount).toBe(1);
    // syncing again credits nothing twice
    expect(syncAwards(s, [], { daily, lifetimeMs: 0 }, "2026-08-04").weekCount).toBe(1);
  });

  it("den items cover every honor slot, with fractions on the ladders", () => {
    const items = awardItems(fresh());
    expect(items).toHaveLength(10); // cowrie, engravings, 3 amphora, 4 whale-fall, weeks
    const rep5 = items.find((i) => i.id === "rep5")!;
    expect(rep5.frac).toBe(0);
    expect(rep5.earned).toBe(false);
  });
});
