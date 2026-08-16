import { readFileSync } from "node:fs";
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
    // deep is the glow colourway: it completes grown's creep and then holds,
    // rather than being a size of its own
    const deep = inkyScale(stats({ lifetimeMin: 500 * 60 }));
    expect(deep).toBeCloseTo(inkyScale(stats({ lifetimeMin: 199 * 60 })), 2);
    expect(deep).toBe(inkyScale(stats({ lifetimeMin: 5000 * 60 })));
    expect(deep).toBeLessThanOrEqual(inkyScale(stats({ lifetimeMin: 60 * 60 })) * 1.08 + 1e-9);
  });

  it("never shrinks him — growth is one-way across every threshold", () => {
    // passing 200h used to hand back the flat "deep" base and undo the 8% he
    // had already crept to, so a milestone made him visibly smaller
    let prev = 0;
    for (const h of [0.1, 1, 2.9, 3, 10, 14.9, 15, 30, 59.9, 60, 120, 199, 199.9, 200, 400, 1000]) {
      const s = inkyScale(stats({ lifetimeMin: h * 60 }));
      expect(s, `${h}h shrank`).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = s;
    }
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

describe("how he is lit", () => {
  const css = readFileSync(new URL("../deep.css", import.meta.url), "utf8");

  it("the resting look and his cast shadow come from the dials, not literals", () => {
    // A hard-coded brightness()/black here is what put a shadow over him on the
    // daylit plate — the rules must read the per-plate dials instead.
    expect(css).toMatch(/\.inky\.is-resting \.inky-sprite \{\s*filter: var\(--inky-rest\)/);
    expect(css).toContain("rgba(var(--inky-cast), var(--inky-cast-a))");
    expect(css).not.toMatch(/filter: brightness\(0\.68\) saturate\(0\.85\)/);
  });

  it("the abyss default is unchanged: asleep down there he still dims", () => {
    expect(css).toMatch(/--inky-rest: brightness\(0\.68\) saturate\(0\.85\);/);
    expect(css).toMatch(/--inky-cast: 0, 0, 0;/);
    expect(css).toMatch(/--inky-cast-a: 0\.55;/);
  });

  it("the daylit hero HAZES — it never darkens him", () => {
    const day = css.match(
      /html\[data-skin="deep"\]:not\(\.dark\) \.inky-hero \{([\s\S]*?)\n\}/,
    );
    expect(day).not.toBeNull();
    const block = day![1].replace(/\/\*[\s\S]*?\*\//g, ""); // the note explains the mistake by name
    // opacity/saturate pull him back into bright water; brightness below 1 or a
    // black cast is the mistake this rule exists to prevent
    expect(block).toMatch(/--inky-rest:[^;]*opacity\(/);
    expect(block).not.toMatch(/brightness\(0/);
    expect(block).not.toMatch(/--inky-cast: 0, 0, 0/);
  });
});
