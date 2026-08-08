/**
 * Inky — Ken's own toy renders, made to live and made yours.
 *
 *   idle   a slow swim, and he blinks so he never sits there staring
 *   poke   tap him and he swims a lap on the spot, trailing musical notes
 *
 * He faces you, always. There is no turnaround: cross-fading two stills of a
 * FACE draws two faces at once, and no amount of extra frames fixes that — a
 * real turn needs real geometry, which is a later job. So the vocabulary here
 * is deliberately one gesture, done well.
 *
 * Tapping HIM is playing with him; tapping the water around him opens the den.
 *
 * Data contract unchanged: hours → size, today's minutes → glow, streak →
 * bioluminescence. Scores never reach here.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { HeroProps } from "../index.ts";
import { impactMedium } from "../../ui/haptics.ts";
import { freckleCount, glowCharge, inkyScale, inkyStage, isResting } from "./inkyStages.ts";
import { EYES, colorway, useInkyLook } from "./useInkyLook.ts";
import eggShell from "./img/egg.webp";

/** How long the swim burst runs (the CSS path is timed to it). */
const SWIM_MS = 1900;

/** Past this much travel the gesture was a scroll or a drag across him, not a
 *  poke — matches the slop the readers use to tell a tap from a swipe. */
const TAP_SLOP = 10;

/** Notes he lets off when poked — a practice app's bubbles. */
const NOTES = ["♪", "♫", "♩", "♬", "♪"];

/** The character, as photographed. Every colourway is its own render, so there
 *  is nothing to tint and nothing to mirror. */
export function InkyImage({
  src,
  className = "",
  style,
}: {
  src: string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span className={["inky-img", className].join(" ")} style={style}>
      <img src={src} alt="" draggable={false} />
    </span>
  );
}

export function InkySprite({
  stats,
  className = "",
  interactive = false,
  onSea,
}: {
  stats: HeroProps["stats"];
  className?: string;
  /** Answer pokes (the home hero does; cameos don't). */
  interactive?: boolean;
  /** Tapping the open water around him — the way into the den. */
  onSea?: () => void;
}) {
  const stage = inkyStage(stats);
  const resting = isResting(stats);
  const way = colorway(useInkyLook((s) => s.colorway));
  const [poke, setPoke] = useState(0);
  const [swimming, setSwimming] = useState(false);
  const [blink, setBlink] = useState(0);
  const timers = useRef<number[]>([]);
  const down = useRef<{ x: number; y: number } | null>(null);
  const pokedAt = useRef(0);

  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);

  // Idle life. A face that never moves reads as a mask, so he blinks every few
  // seconds — the one thing that keeps a still render from feeling like one.
  useEffect(() => {
    if (!interactive || swimming || stage === "egg") return;
    let live = true;
    const idle: number[] = [];
    const schedule = (n: number) => {
      if (!live) return;
      idle.push(
        window.setTimeout(
          () => {
            if (!live) return;
            setBlink((b) => b + 1);
            schedule(n + 1);
          },
          3200 + ((n * 1700) % 4200),
        ),
      );
    };
    schedule(0);
    return () => {
      live = false;
      idle.forEach(window.clearTimeout);
    };
  }, [interactive, swimming, stage]);

  const onPoke = () => {
    if (!interactive) return;
    pokedAt.current = Date.now();
    impactMedium();
    setPoke((n) => n + 1);
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    if (stage === "egg") return;
    // restart cleanly if he is poked again mid-swim
    setSwimming(true);
    timers.current.push(window.setTimeout(() => setSwimming(false), SWIM_MS));
  };

  const style: CSSProperties = {
    ["--inky-scale" as string]: inkyScale(stats),
    ["--inky-glow" as string]: glowCharge(stats),
    // the streak, as bioluminescence rather than painted-on freckles
    ["--inky-lume" as string]: freckleCount(stats) / 14,
    ["--inky-swim-ms" as string]: `${SWIM_MS}ms`,
  };

  const eyes = EYES[way.eyeKey];

  return (
    <div
      className={[
        "inky",
        `inky-${stage}`,
        resting ? "is-resting" : "",
        interactive ? "is-interactive" : "",
        swimming ? "is-swimming" : "",
        className,
      ].join(" ")}
      style={style}
      // the water around him opens the den — but never as the tail of a poke,
      // whose click can land here if he has already darted out from under the
      // finger
      onClick={() => {
        if (Date.now() - pokedAt.current < 500) return;
        onSea?.();
      }}
    >
      {stage === "egg" && <img className="inky-egg" src={eggShell} alt="" aria-hidden="true" />}
      <span
        className="inky-swim"
        // remounting restarts the swim, so a second poke replays it from the top
        key={swimming ? `s${poke}` : "idle"}
        onPointerDown={(e) => {
          down.current = { x: e.clientX, y: e.clientY };
        }}
        // The poke rides pointerup, NOT click: a real thumb drifts a few pixels,
        // and iOS reads that as the start of a scroll and swallows the click
        // entirely — so a click-driven poke simply never fires on a phone.
        // pointerup still arrives; a gesture that truly becomes a scroll gets
        // pointercancel instead, which is exactly when we don't want a poke.
        onPointerUp={(e) => {
          const from = down.current;
          down.current = null;
          if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP_SLOP) return;
          onPoke();
        }}
        onPointerCancel={() => {
          down.current = null;
        }}
        // touching HIM is playing with him — it never opens the den
        onClick={(e) => e.stopPropagation()}
      >
        <InkyImage className="inky-sprite" src={way.sprite} />
        {/* he blinks — the lids sit on his own measured eyes */}
        {eyes && blink > 0 && !swimming && (
          <span className="inky-face" key={`b${blink}`} aria-hidden="true">
            {eyes.eyes.map((eye, i) => (
              <span
                key={i}
                className="inky-lid"
                style={{
                  left: `${(eye.x - eye.w / 2) * 100}%`,
                  top: `${(eye.y - eye.h / 2) * 100}%`,
                  width: `${eye.w * 100}%`,
                  height: `${eye.h * 100}%`,
                  background: `linear-gradient(180deg, ${eyes.lid[0]}, ${eyes.lid[1]})`,
                }}
              />
            ))}
          </span>
        )}
      </span>
      {poke > 0 && (
        <span className="inky-notes" key={`n${poke}`} aria-hidden="true">
          {NOTES.map((n, i) => (
            <i key={i}>{n}</i>
          ))}
        </span>
      )}
      <span className="inky-floor" aria-hidden="true" />
    </div>
  );
}

export function InkyHero({ stats, onSea }: HeroProps & { onSea?: () => void }) {
  return <InkySprite stats={stats} className="inky-hero" interactive onSea={onSea} />;
}

/** The sprite the rest of the skin (den, ceremony) shows him with. */
export function useInkyDefault(): string {
  return colorway(useInkyLook((s) => s.colorway)).sprite;
}
