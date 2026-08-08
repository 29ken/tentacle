/**
 * One hook that gathers everything a skin hero needs from the stores that
 * already exist — no new persistence, no new sync. The hero is a *rendering*
 * of the player's real record:
 *   streak      — same override-aware computation HomeView uses,
 *   bestStreak  — useGamification's high-water mark (floored by the current
 *                 streak, so a fresh device without the gamification backfill
 *                 still shows what it can prove),
 *   lifetime/today/week minutes — the studio practice clock's totals,
 *   level       — XP level (quests).
 */
import { useGamification } from "../state/useGamification.ts";
import { useHistory } from "../state/useHistory.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { streakDays } from "../state/history.ts";
import { levelFromXp } from "../state/quests.ts";
import { todayMs, weekMs } from "../state/studioTime.ts";
import type { HeroStats } from "./milestones.ts";

export function useHeroStats(): HeroStats {
  const runs = useHistory((s) => s.runs);
  const frozenDays = useGamification((s) => s.frozenDays);
  const storedBest = useGamification((s) => s.bestStreak);
  const xp = useGamification((s) => s.xp);
  const streakOverride = useStreakOverride((s) => s.value);
  const totals = useStudioSession((s) => s.totals);

  // The Settings testing override previews the DISPLAYED streak only — it must
  // not leak into bestStreak, or collection rungs would earn and then un-earn
  // when the override clears (milestones' earned-stays-earned contract).
  const realStreak = streakDays(runs, new Date(), new Set(frozenDays));
  const streak = streakOverride != null ? streakOverride : realStreak;
  const bestStreak = Math.max(storedBest, realStreak);
  const { level } = levelFromXp(xp);

  return {
    streak,
    bestStreak,
    lifetimeMin: totals.lifetimeMs / 60_000,
    todayMin: todayMs(totals) / 60_000,
    weekMin: weekMs(totals) / 60_000,
    runCount: runs.length,
    level,
  };
}
