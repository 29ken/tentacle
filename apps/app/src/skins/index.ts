/**
 * Skin registry — the "identity" UI styles that can replace the classic
 * look from Settings (see state/useTheme `skin`). Each identity is a complete
 * world: a token set (skins/<id>.css, light + dark), an atmospheric backdrop,
 * a hero object grown by real practice stats, and a milestone collection whose
 * names live in that world (skins/milestones.ts).
 *
 * Design north star (adapted from Opal's "focus is precious" system): one lit
 * hero object per screen, glow instead of shadow, two type registers (working
 * sans + ceremonial serif), rationed iridescence, virtue-named rewards.
 */
import type { ComponentType } from "react";
import type { Skin } from "../state/useTheme.ts";
import type { HeroStats } from "./milestones.ts";
import { InkyHero } from "./deep/InkyHero.tsx";

/** The non-classic identities. */
export type SkinId = Exclude<Skin, "classic">;

export interface HeroProps {
  stats: HeroStats;
  /** The Deep's hero: tapping the water around the creature. */
  onSea?: () => void;
  /** The Deep's hero: tapping the creature ITSELF. When given it replaces the
   *  poke — he goes somewhere instead of swimming. */
  onTap?: () => void;
  /** Index into the hours milestone ladder (0 = nothing earned yet). */
  tier: number;
  /** The player just finished a graded run — greet it (The Deep celebrates). */
  cheer?: boolean;
  /** The Deep: the egg has just been handed over (sign-up done) — play it
   *  arriving in the water, once. */
  arrive?: boolean;
}

export interface SkinMeta {
  id: SkinId;
  /** Display name of the identity (a proper noun — untranslated, like a title). */
  name: string;
  /** One-line description of the world, for the Settings picker. */
  tagline: string;
  /** Small-caps label over the hero's rank line ("Depth", "Venue", …). */
  axisLabel: string;
  /** What a practice session is called in this world (used in ambient copy). */
  sessionWord: string;
  hero: ComponentType<HeroProps>;
}

export const SKINS: SkinMeta[] = [
  {
    id: "deep",
    name: "The Deep",
    tagline: "An abyss lit by what you practice — Inky grows with every dive.",
    axisLabel: "Depth",
    sessionWord: "dive",
    hero: InkyHero,
  },
];

export function skinMeta(id: SkinId): SkinMeta {
  // The registry always holds every id; the find can only miss if the two
  // lists drift, which the SkinId type prevents.
  return SKINS.find((s) => s.id === id) ?? SKINS[0];
}
