/**
 * Inky on the studio door.
 *
 * The door used to draw the classic flat mascot, which is the wrong character
 * here: in The Deep he is a photographed vinyl toy with the player's own
 * colourway and face (useInkyLook), and meeting a different Inky one tab over
 * reads as a different app. This is the same `InkySprite` the home hero uses,
 * on the same real stats, so he is at the same stage of growth, carries the
 * same glow charge from today's minutes, blinks, and answers a poke.
 *
 * No `onSea`: the den is reached from home, and the water around him on this
 * screen is the descent, not a door.
 */
import { InkySprite } from "./InkyHero.tsx";
import { useHeroStats } from "../useHeroStats.ts";

export function DoorInky() {
  const stats = useHeroStats();
  return <InkySprite stats={stats} className="door-inky" interactive />;
}
