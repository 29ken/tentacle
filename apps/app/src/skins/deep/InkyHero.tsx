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
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { HeroProps } from "../index.ts";
import { impactMedium } from "../../ui/haptics.ts";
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
import inkyTurned from "./img/inky-3q.webp";
import inkletSprite from "./img/inklet.webp";
import eggShell from "./img/egg.webp";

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

/** How long he stays turned toward you after a poke. */
const TURN_MS = 1500;

/** Inky, alive on the water plate — used by the hero and reusable elsewhere.
 *
 *  Poke him and he answers: a squash-and-settle, a bloom of light, a rush of
 *  bubbles, a firm haptic — and, if he's grown enough to have a second view,
 *  he turns to face you for a moment before drifting back. It's the one place
 *  the character breaks his idle, so it stays worth doing. */
export function InkySprite({
  stats,
  className = "",
  interactive = false,
}: {
  stats: HeroProps["stats"];
  className?: string;
  /** Answer taps (the home hero does; the den's cameo doesn't). */
  interactive?: boolean;
}) {
  const stage = inkyStage(stats);
  const resting = isResting(stats);
  // A counter, not a flag: re-poking mid-answer restarts the animation.
  const [poke, setPoke] = useState(0);
  const [turned, setTurned] = useState(false);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);

  const answer = () => {
    if (!interactive) return;
    impactMedium();
    setPoke((n) => n + 1);
    // he can only turn if we have a second view of him
    if (stage === "grown" || stage === "deep" || stage === "juvenile") {
      setTurned(true);
      timers.current.push(window.setTimeout(() => setTurned(false), TURN_MS));
    }
  };

  const sprite = turned ? inkyTurned : INKY_SPRITE[stage];
  const style: CSSProperties = {
    ["--inky-scale" as string]: inkyScale(stats),
    ["--inky-glow" as string]: glowCharge(stats),
    // the streak, as bioluminescence rather than painted-on freckles
    ["--inky-lume" as string]: freckleCount(stats) / 14,
  };
  return (
    <div
      className={[
        "inky",
        `inky-${stage}`,
        resting ? "is-resting" : "",
        interactive ? "is-interactive" : "",
        className,
      ].join(" ")}
      style={style}
      onPointerDown={answer}
    >
      {stage === "egg" && <img className="inky-egg" src={eggShell} alt="" aria-hidden="true" />}
      <img
        key={poke} /* restarts the answer animation on every poke */
        className={["inky-sprite", poke > 0 ? "is-poked" : ""].join(" ")}
        src={sprite}
        alt=""
        draggable={false}
      />
      {poke > 0 && (
        <span className="inky-bubbles" key={`b${poke}`} aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      )}
      <span className="inky-floor" aria-hidden="true" />
    </div>
  );
}

export function InkyHero({ stats }: HeroProps) {
  return <InkySprite stats={stats} className="inky-hero" interactive />;
}
