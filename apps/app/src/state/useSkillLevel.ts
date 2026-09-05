/**
 * The player's skill level — a per-ACCOUNT setting (persisted) that sets how
 * strict intonation grading is. Chosen at onboarding (Part 4) and overridable in
 * Settings; drives the green/yellow bands the live scorer and the deep report
 * grade against (see scoring/grade → LEVEL_BANDS).
 *
 * It was a device-global key, and that is wrong wherever a device is shared:
 * onboarding is a device flag, so the beginner who signs in after an advanced
 * player is never asked and is graded against THEIR bands — every run scored
 * lower and stamped with their grader config (currentGraderStamp), which is then
 * what XP, quests, badges and the class leaderboard report.
 *
 * `null` = unset: grading keeps the historical DEFAULT_BANDS (15/35) so an
 * existing user's scores don't shift until they pick a level. Guarded localStorage
 * (no-ops under Node/vitest), same pattern as state/useInstrument and state/useA4.
 */
import { create } from "zustand";
import { bandsForLevel, graderStamp, type Bands, type SkillLevel } from "../scoring/grade.ts";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";

const KEY = "tentacle.skillLevel";
const LEVELS = new Set<SkillLevel>(["beginner", "intermediate", "advanced"]);

/** The persisted level (or null when unset) — also readable outside React. */
export function loadSkillLevel(): SkillLevel | null {
  if (!canStore()) return null;
  try {
    const v = localStorage.getItem(scopedKey(KEY));
    return v && LEVELS.has(v as SkillLevel) ? (v as SkillLevel) : null;
  } catch {
    return null;
  }
}

function persist(level: SkillLevel | null): void {
  if (!canStore()) return;
  try {
    if (level) localStorage.setItem(scopedKey(KEY), level);
    else localStorage.removeItem(scopedKey(KEY));
  } catch {
    /* ignore */
  }
}

interface SkillLevelState {
  /** null = unset (defaults to the historical 15/35 bands). */
  level: SkillLevel | null;
  /** Grading bands for the current level (DEFAULT_BANDS when unset). */
  bands: Bands;
  setLevel: (level: SkillLevel | null) => void;
}

export const useSkillLevel = create<SkillLevelState>((set) => {
  const level = loadSkillLevel();
  return {
    level,
    bands: bandsForLevel(level),
    setLevel: (next) => {
      const level = next && LEVELS.has(next) ? next : null;
      persist(level);
      set({ level, bands: bandsForLevel(level) });
    },
  };
});

accountScope.register({
  reload: () => {
    const level = loadSkillLevel();
    useSkillLevel.setState({ level, bands: bandsForLevel(level) });
  },
  // A level picked at onboarding — which runs signed out — belongs to whoever
  // then signs in, but never over a level the account has already declared.
  absorbAnon: (readAnon) => {
    if (useSkillLevel.getState().level !== null) return;
    const anon = readAnon(KEY);
    if (anon && LEVELS.has(anon as SkillLevel)) {
      useSkillLevel.getState().setLevel(anon as SkillLevel);
    }
  },
});

/** graderStamp() for the CURRENT strictness setting — spread into a PracticeRun
 *  at record time so the stored score carries the config that produced it. */
export function currentGraderStamp(expressive = false): ReturnType<typeof graderStamp> {
  return graderStamp(useSkillLevel.getState().bands, expressive);
}
