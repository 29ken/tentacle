/**
 * Skin registry — the four "identity" UI styles that can replace the classic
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
import { HallHero } from "./heroes/HallHero.tsx";
import { AtelierHero } from "./heroes/AtelierHero.tsx";
import { NocturneHero } from "./heroes/NocturneHero.tsx";

/** The non-classic identities. */
export type SkinId = Exclude<Skin, "classic">;

export interface HeroProps {
  stats: HeroStats;
  /** The Deep's hero: tapping the water around the creature opens the den. */
  onSea?: () => void;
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
  {
    id: "hall",
    name: "After Hours",
    tagline: "A dark concert hall, one spotlight — play your way to grander stages.",
    axisLabel: "Venue",
    sessionWord: "performance",
    hero: HallHero,
  },
  {
    id: "atelier",
    name: "The Atelier",
    tagline: "A luthier's bench — practice lays the varnish, coat by amber coat.",
    axisLabel: "Varnish",
    sessionWord: "day at the bench",
    hero: AtelierHero,
  },
  {
    id: "nocturne",
    name: "Nocturne",
    tagline: "A night sky that fills as you play — every piece another star.",
    axisLabel: "Sky",
    sessionWord: "nocturne",
    hero: NocturneHero,
  },
];

export function skinMeta(id: SkinId): SkinMeta {
  // The registry always holds all four ids; the find can only miss if the two
  // lists drift, which the SkinId type prevents.
  return SKINS.find((s) => s.id === id) ?? SKINS[0];
}
