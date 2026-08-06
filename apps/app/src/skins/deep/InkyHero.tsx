/**
 * Inky — rendered from Ken's own toy photography, not drawn.
 *
 * The hero is a cut-out sprite of the character sheet composited onto the
 * generated water plate, so what you see is the real vinyl figure with real
 * studio lighting. The app supplies the LIFE around it: a slow buoyant drift,
 * a bioluminescent rim that brightens with the streak, a warm under-glow
 * charged by today's practice, and a contact shadow on the ledge. Editions
 * swap the sprite (inklet → juvenile → grown); continuous growth inside an
 * edition scales it.
 *
 * Data contract is unchanged (skins/deep/inkyStages): hours → edition + scale,
 * today's minutes → glow, streak → luminescence. Scores never reach here.
 */
import type { CSSProperties } from "react";
import type { HeroProps } from "../index.ts";
import {
  freckleCount,
  glowCharge,
  inkyScale,
  inkyStage,
  isResting,
  type InkyStage,
} from "./inkyStages.ts";
import inkyGrown from "./img/inky.webp";
import inkyJuvenile from "./img/inky-front.webp";
import inkletSprite from "./img/inklet.webp";

/** Which render stands in for each edition. */
export const INKY_SPRITE: Record<InkyStage, string> = {
  egg: inkletSprite, // curled inside the shell, dimmed
  inklet: inkletSprite,
  settler: inkletSprite,
  juvenile: inkyJuvenile,
  grown: inkyGrown,
  deep: inkyGrown,
};

/** The sprite the rest of the skin (den, ceremony) shows him with. */
export const INKY_DEFAULT = inkyGrown;

/** Inky, alive on the water plate — used by the hero and reusable elsewhere. */
export function InkySprite({
  stats,
  className = "",
}: {
  stats: HeroProps["stats"];
  className?: string;
}) {
  const stage = inkyStage(stats);
  const resting = isResting(stats);
  const style: CSSProperties = {
    ["--inky-scale" as string]: inkyScale(stats),
    ["--inky-glow" as string]: glowCharge(stats),
    // the streak, as bioluminescence rather than painted-on freckles
    ["--inky-lume" as string]: freckleCount(stats) / 14,
  };
  return (
    <div
      className={["inky", `inky-${stage}`, resting ? "is-resting" : "", className].join(" ")}
      style={style}
    >
      {stage === "egg" && <span className="inky-egg" aria-hidden="true" />}
      <img className="inky-sprite" src={INKY_SPRITE[stage]} alt="" draggable={false} />
      <span className="inky-floor" aria-hidden="true" />
    </div>
  );
}

export function InkyHero({ stats }: HeroProps) {
  return <InkySprite stats={stats} className="inky-hero" />;
}
