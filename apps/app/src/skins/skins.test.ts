import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SKIN_BG } from "../state/useTheme.ts";
import { SKINS } from "./index.ts";
import {
  HOUR_MILESTONES,
  STREAK_MILESTONES,
  fmtHours,
  fmtMin,
  heroRankName,
  depthLevel,
  heroTier,
  lightLevel,
  lightTier,
  isEarned,
  milestoneFrac,
  nextMilestone,
  type HeroStats,
} from "./milestones.ts";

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

describe("milestones", () => {
  it("ladders are sorted and named in every identity", () => {
    for (const ladder of [HOUR_MILESTONES, STREAK_MILESTONES]) {
      for (let i = 1; i < ladder.length; i++) {
        expect(ladder[i].threshold).toBeGreaterThan(ladder[i - 1].threshold);
      }
      for (const m of ladder) {
        for (const s of SKINS) {
          expect(m.names[s.id]?.length ?? 0).toBeGreaterThan(0);
        }
      }
    }
  });

  it("earning follows hours and BEST streak (a break never un-earns)", () => {
    const s = stats({ lifetimeMin: 10 * 60, bestStreak: 14, streak: 0 });
    expect(isEarned(HOUR_MILESTONES[2], s)).toBe(true); // 10h rung
    expect(isEarned(HOUR_MILESTONES[3], s)).toBe(false); // 25h rung
    expect(isEarned(STREAK_MILESTONES[2], s)).toBe(true); // 14d rung, streak now 0
  });

  it("lightTier counts earned streak rungs — the other ladder", () => {
    expect(lightTier(stats({}))).toBe(0);
    expect(lightTier(stats({ bestStreak: 3 }))).toBe(1);
    expect(lightTier(stats({ bestStreak: 200 }))).toBe(7);
  });

  it("gives the scene two independent 0..1 dials", () => {
    // hours take you deeper, streak lights it back up — and one never moves
    // the other, which is the whole point of having two ladders
    expect(depthLevel(stats({}))).toBe(0);
    expect(lightLevel(stats({}))).toBe(0);
    expect(depthLevel(stats({ lifetimeMin: 1000 * 60 }))).toBe(1);
    expect(lightLevel(stats({ bestStreak: 200 }))).toBe(1);
    expect(lightLevel(stats({ lifetimeMin: 1000 * 60 }))).toBe(0);
    expect(depthLevel(stats({ bestStreak: 200 }))).toBe(0);
    // and both stay inside the range they promise the CSS
    for (const h of [0, 1, 10, 60, 5000, 100000]) {
      const d = depthLevel(stats({ lifetimeMin: h * 60 }));
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
    }
    for (const b of [0, 1, 5, 99, 200, 4000]) {
      const l = lightLevel(stats({ bestStreak: b }));
      expect(l).toBeGreaterThanOrEqual(0);
      expect(l).toBeLessThanOrEqual(1);
    }
  });

  it("deepens monotonically — a rung never makes the world shallower", () => {
    let prev = -1;
    for (const h of [0, 1, 5, 10, 25, 50, 100, 250, 500, 1000]) {
      const d = depthLevel(stats({ lifetimeMin: h * 60 }));
      expect(d).toBeGreaterThanOrEqual(prev);
      prev = d;
    }
  });

  it("heroTier counts earned hour rungs; rank names stay in-world", () => {
    expect(heroTier(stats({}))).toBe(0);
    expect(heroTier(stats({ lifetimeMin: 60 }))).toBe(1);
    expect(heroTier(stats({ lifetimeMin: 1000 * 60 }))).toBe(9);
    // Tier 0 shows the first rung as the aspiration, not a blank.
    expect(heroRankName("deep", stats({}))).toBe(HOUR_MILESTONES[0].names.deep);
    expect(heroRankName("hall", stats({ lifetimeMin: 5 * 60 }))).toBe(
      HOUR_MILESTONES[1].names.hall,
    );
  });

  it("nextMilestone picks the closest locked rung and clamps its fraction", () => {
    const s = stats({ lifetimeMin: 4.5 * 60, bestStreak: 1 });
    const next = nextMilestone(s);
    expect(next?.id).toBe("h5"); // 90% of the 5h rung beats 33% of the 3d rung
    expect(milestoneFrac(next!, s)).toBeCloseTo(0.9);
    // Everything earned → nothing next.
    expect(nextMilestone(stats({ lifetimeMin: 1000 * 60, bestStreak: 200 }))).toBeNull();
  });

  it("formats durations for the stat row", () => {
    expect(fmtMin(45)).toBe("45m");
    expect(fmtMin(247)).toBe("4h 07m");
    expect(fmtHours(30)).toBe("30m");
    expect(fmtHours(137 * 60 + 30)).toBe("137h");
  });
});

describe("skin css ↔ native chrome sync", () => {
  // The native status bar + <meta theme-color> read SKIN_BG (useTheme.ts); the
  // web paints --md-surface (skins/<id>.css). These must be the same color or
  // the iOS status bar visibly mismatches the page behind it.
  for (const s of SKINS) {
    it(`${s.id} --md-surface matches SKIN_BG in both appearances`, () => {
      const css = readFileSync(fileURLToPath(new URL(`./${s.id}.css`, import.meta.url)), "utf8");
      // First --md-surface in the file = light block; first after ".dark" = dark.
      const darkAt = css.indexOf(`html[data-skin="${s.id}"].dark`);
      expect(darkAt).toBeGreaterThan(0);
      const surface = (text: string) => text.match(/--md-surface:\s*(#[0-9a-fA-F]{6})/)?.[1];
      expect(surface(css.slice(0, darkAt))?.toLowerCase()).toBe(SKIN_BG[s.id].light);
      expect(surface(css.slice(darkAt))?.toLowerCase()).toBe(SKIN_BG[s.id].dark);
    });
  }
});
