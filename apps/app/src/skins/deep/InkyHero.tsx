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
import { useForegroundEpoch } from "../../ui/useForeground.ts";
import { freckleCount, glowCharge, inkyScale, inkyStage, isResting } from "./inkyStages.ts";
import { EYES, colorway, useInkyLook } from "./useInkyLook.ts";
import { eyeBoxes, faceLayers, facelessBase, isCustomised, type PartLayer } from "./parts.ts";
import eggShell from "./img/egg.webp";

/** How long the swim burst runs (the CSS path is timed to it). */
const SWIM_MS = 1900;

/** Past this much travel the gesture was a scroll or a drag across him, not a
 *  poke — matches the slop the readers use to tell a tap from a swipe. */
const TAP_SLOP = 10;

/** Notes he lets off when poked — a practice app's bubbles. */
const NOTES = ["♪", "♫", "♩", "♬", "♪"];

/** One part of a built face, placed on the same canvas as the base render. */
function Part({ layer }: { layer: PartLayer }) {
  return (
    <img
      className="inky-part"
      src={layer.src}
      alt=""
      draggable={false}
      style={{
        left: `${layer.x * 100}%`,
        top: `${layer.y * 100}%`,
        width: `${layer.w * 100}%`,
        // a hat hangs off its lower edge so it sits ON the dome whatever its height
        transform: layer.anchor === "bottom" ? "translate(-50%, -100%)" : "translate(-50%, -50%)",
      }}
    />
  );
}

/**
 * The character. Untouched, that is his own photograph — a better picture than
 * any rebuild of it, and it is what makes every colourway work. Once the
 * player changes a feature he is assembled instead: blank base plus parts.
 */
export function InkyImage({
  src,
  className = "",
  style,
  parts,
}: {
  src: string;
  className?: string;
  style?: CSSProperties;
  /** Face layers to draw over the base; `src` should be the blank render. */
  parts?: PartLayer[];
}) {
  // He is drawn through a drop-shadow, which puts him on a layer of his own, and
  // he swims by transform, which the compositor animates without ever repainting
  // that layer. Come back from the app switcher and iOS hands the layer back as
  // it last rasterized it — his whole square canvas in the shadow, a faint box
  // around him that nothing repaints away. Poking him was the only cure, because
  // a poke remounts him; this does the same on the way in. A new key is a new
  // element, and a new element is a new layer.
  const epoch = useForegroundEpoch();
  return (
    <span key={epoch} className={["inky-img", className].join(" ")} style={style}>
      <img src={src} alt="" draggable={false} />
      {parts?.map((l) => (
        <Part key={l.key} layer={l} />
      ))}
    </span>
  );
}

export interface InkyLook {
  src: string;
  parts?: PartLayer[];
  /** Where his eyes are, so the blink lands on them. */
  eyes: { x: number; y: number; w: number; h: number }[] | null;
  lid: [string, string];
}

/** What to draw him with right now: his photograph, or his built face. */
export function useInkyLooks(): InkyLook {
  const way = colorway(useInkyLook((s) => s.colorway));
  const face = useInkyLook((s) => s.face);
  const measured = EYES[way.eyeKey];
  const lid = measured?.lid ?? EYES["blk-0"].lid;
  if (!isCustomised(face)) {
    return { src: way.sprite, eyes: measured?.eyes ?? null, lid };
  }
  // his own body with the face erased, so the colour survives being customised;
  // a built face puts the eyes where WE put them, so the blink needs no table
  return { src: facelessBase(way.id), parts: faceLayers(face, way.id), eyes: eyeBoxes(way.id), lid };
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
  const look = useInkyLooks();
  const foreground = useForegroundEpoch();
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

  return (
    <div
      className={[
        "inky",
        `inky-${stage}`,
        resting ? "is-resting" : "",
        interactive ? "is-interactive" : "",
        swimming ? "is-swimming" : "",
        // a tall hat needs headroom, so he gives a little back
        look.parts?.some((l) => l.key === "hat") ? "has-hat" : "",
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
      {/* the egg drifts by transform behind its own glow, so it strands the same
          stale square he does — it heals the same way */}
      {stage === "egg" && (
        <img className="inky-egg" key={foreground} src={eggShell} alt="" aria-hidden="true" />
      )}
      <span
        className="inky-swim"
        // Remounting restarts the swim, so a second poke replays it from the top.
        // The foreground count is in here for a different reason: THIS is the
        // element the poke rebuilds, and the poke is the one cure for the stale
        // square we ever saw work. It is the promoted layer — `will-change` plus
        // a transform animation — so if the bad raster is in its own backing
        // store, rebuilding the sprite inside it would never have reached it.
        key={`${foreground}:${swimming ? `s${poke}` : "idle"}`}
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
        <InkyImage className="inky-sprite" src={look.src} parts={look.parts} />
        {/* he blinks — the lids sit on his own eyes, measured or placed */}
        {look.eyes && blink > 0 && !swimming && (
          <span className="inky-face" key={`b${blink}`} aria-hidden="true">
            {look.eyes.map((eye, i) => (
              <span
                key={i}
                className="inky-lid"
                style={{
                  left: `${(eye.x - eye.w / 2) * 100}%`,
                  top: `${(eye.y - eye.h / 2) * 100}%`,
                  width: `${eye.w * 100}%`,
                  height: `${eye.h * 100}%`,
                  background: `linear-gradient(180deg, ${look.lid[0]}, ${look.lid[1]})`,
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
