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
import { usePreviewStats } from "../state/usePreviewStats.ts";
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
  const preview = usePreviewStats();

  // The Settings testing override previews the DISPLAYED streak only — it must
  // not leak into bestStreak, or collection rungs would earn and then un-earn
  // when the override clears (milestones' earned-stays-earned contract).
  const realStreak = streakDays(runs, new Date(), new Set(frozenDays));
  const streak = streakOverride != null ? streakOverride : realStreak;
  const bestStreak = Math.max(storedBest, realStreak);
  const { level } = levelFromXp(xp);

  const real: HeroStats = {
    streak,
    bestStreak,
    lifetimeMin: totals.lifetimeMs / 60_000,
    todayMin: todayMs(totals) / 60_000,
    weekMin: weekMs(totals) / 60_000,
    runCount: runs.length,
    level,
  };
  return preview.on ? previewStats(preview, real) : real;
}

/**
 * The dialled-in record. `bestStreak` moves with `streak` on purpose: the
 * ladders measure the streak line against the HIGH-WATER mark, so previewing
 * the current streak alone would leave the den, the den's light and half the
 * hero untouched — which reads as the control being broken.
 */
function previewStats(p: { hours: number; streak: number; todayMin: number }, real: HeroStats): HeroStats {
  const lifetimeMin = p.hours * 60;
  return {
    ...real,
    streak: p.streak,
    bestStreak: p.streak,
    lifetimeMin,
    todayMin: p.todayMin,
    // a plausible week rather than a real one, so the stat row isn't nonsense
    weekMin: Math.min(lifetimeMin, p.todayMin * 4),
    runCount: Math.max(real.runCount, p.hours > 0 ? 1 : 0),
  };
}
