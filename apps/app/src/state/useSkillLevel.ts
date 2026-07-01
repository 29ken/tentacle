/**
 * The player's skill level — a single app-wide setting (persisted) that sets how
 * strict intonation grading is. Chosen at onboarding (Part 4) and overridable in
 * Settings; drives the green/yellow bands the live scorer and the deep report
 * grade against (see scoring/grade → LEVEL_BANDS).
 *
 * `null` = unset: grading keeps the historical DEFAULT_BANDS (15/35) so an
 * existing user's scores don't shift until they pick a level. Guarded localStorage
 * (no-ops under Node/vitest), same pattern as state/useInstrument and state/useA4.
 */
import { create } from "zustand";
import { bandsForLevel, type Bands, type SkillLevel } from "../scoring/grade.ts";

const KEY = "tentacle.skillLevel";
const LEVELS = new Set<SkillLevel>(["beginner", "intermediate", "advanced"]);

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

/** The persisted level (or null when unset) — also readable outside React. */
export function loadSkillLevel(): SkillLevel | null {
  if (!canStore()) return null;
  try {
    const v = localStorage.getItem(KEY);
    return v && LEVELS.has(v as SkillLevel) ? (v as SkillLevel) : null;
  } catch {
    return null;
  }
}

function persist(level: SkillLevel | null): void {
  if (!canStore()) return;
  try {
    if (level) localStorage.setItem(KEY, level);
    else localStorage.removeItem(KEY);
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
