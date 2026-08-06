import { describe, expect, it } from "vitest";
import type { HeroStats } from "../milestones.ts";
import { MILESTONES } from "../milestones.ts";
import { freckleCount, glowCharge, inkyScale, inkyStage, isResting } from "./inkyStages.ts";
import { pendingCeremonies } from "./deepState.ts";

function stats(over: Partial<HeroStats>): HeroStats {
  return {
    streak: 0,
    bestStreak: 0,
    lifetimeMin: 0,
    todayMin: 0,
    weekMin: 0,
    runCount: 0,
    level: 1,
    ...over,
  };
}

describe("inky stages", () => {
  it("starts as an egg and hatches on any practice at all", () => {
    expect(inkyStage(stats({}))).toBe("egg");
    expect(inkyStage(stats({ lifetimeMin: 1 }))).toBe("inklet");
    expect(inkyStage(stats({ runCount: 1 }))).toBe("inklet"); // a graded take counts too
  });

  it("editions follow lifetime hours; deep is a colorway, not a size", () => {
    expect(inkyStage(stats({ lifetimeMin: 3 * 60 }))).toBe("settler");
    expect(inkyStage(stats({ lifetimeMin: 15 * 60 }))).toBe("juvenile");
    expect(inkyStage(stats({ lifetimeMin: 60 * 60 }))).toBe("grown");
    expect(inkyStage(stats({ lifetimeMin: 200 * 60 }))).toBe("deep");
    expect(inkyScale(stats({ lifetimeMin: 60 * 60 }))).toBe(inkyScale(stats({ lifetimeMin: 500 * 60 })));
  });

  it("grows continuously inside a stage, never past the next edition's base", () => {
    const early = inkyScale(stats({ lifetimeMin: 3 * 60 }));
    const late = inkyScale(stats({ lifetimeMin: 14 * 60 }));
    expect(late).toBeGreaterThan(early);
    expect(late).toBeLessThan(inkyScale(stats({ lifetimeMin: 15 * 60 })) + 0.08);
  });

  it("freckles cap and glow charges on today's minutes", () => {
    expect(freckleCount(stats({ streak: 40 }))).toBe(14);
    expect(glowCharge(stats({ todayMin: 0 }))).toBe(0);
    expect(glowCharge(stats({ todayMin: 45 }))).toBe(1);
  });

  it("rests only when lapsed with real history (never guilt on day one)", () => {
    expect(isResting(stats({}))).toBe(false); // brand-new: an egg, not a sleeper
    expect(isResting(stats({ lifetimeMin: 300, streak: 0 }))).toBe(true);
    expect(isResting(stats({ lifetimeMin: 300, streak: 0, todayMin: 5 }))).toBe(false);
  });
});

describe("ceremony queue", () => {
  it("only uncollected earned rungs are due; rarest plays first", () => {
    const s = stats({ lifetimeMin: 10 * 60, bestStreak: 7 }); // h1,h5,h10 + s3,s7 earned
    const all = pendingCeremonies(s, []);
    expect(all.map((m) => m.id)).toContain("h10");
    expect(all[0].id).toBe("h10"); // deepest rung of any ladder leads
    const rest = pendingCeremonies(s, ["h10", "h5"]);
    expect(rest.map((m) => m.id).sort()).toEqual(["h1", "s3", "s7"]);
  });

  it("everything collected → nothing pending (the adoption backfill case)", () => {
    const s = stats({ lifetimeMin: 1000 * 60, bestStreak: 200 });
    expect(pendingCeremonies(s, MILESTONES.map((m) => m.id))).toEqual([]);
  });
});
