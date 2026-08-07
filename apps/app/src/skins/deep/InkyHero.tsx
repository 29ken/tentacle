/**
 * Inky — Ken's own toy renders, made to live and made yours.
 *
 *   idle     a slow swim, plus he blinks and glances aside so he never stares
 *   poke     he turns away, swims a full loop and comes back, trailing notes
 *   drag     pull sideways and he rotates a real 360°, back included
 *
 * One render family throughout: a face-on photograph per colourway, and a
 * five-frame black turnaround (0° / 45° / 90° / 135° / 180°) mirrored for the
 * other half of the circle. A coloured Inky mid-turn wears his hue as a tint
 * over those black frames; face-on he is always the true render.
 *
 * Data contract unchanged: hours → size, today's minutes → glow, streak →
 * bioluminescence. Scores never reach here.
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { HeroProps } from "../index.ts";
import { impactMedium, selectionChanged } from "../../ui/haptics.ts";
import { freckleCount, glowCharge, inkyScale, inkyStage, isResting } from "./inkyStages.ts";
import { colorway, useInkyLook } from "./useInkyLook.ts";
import eggShell from "./img/egg.webp";
import turn45 from "./img/turn-1.webp";
import turn90 from "./img/turn-2.webp";
import turn135 from "./img/turn-back1.webp";
import turn180 from "./img/turn-back0.webp";

/** The turnaround, in degrees away from facing you. */
const TURNS: { deg: number; src: string }[] = [
  { deg: 45, src: turn45 },
  { deg: 90, src: turn90 },
  { deg: 135, src: turn135 },
  { deg: 180, src: turn180 },
];

/** Past this much drag the tap is a turn, not a press. */
const TURN_SLOP = 10;
/** Degrees turned per pixel dragged — a comfortable full spin in one swipe. */
const TURN_RATE = 0.9;

/** The swim burst a poke sets off: a full loop away and back. */
const SWIM: { deg: number; ms: number }[] = [
  { deg: 45, ms: 320 },
  { deg: 90, ms: 420 },
  { deg: 135, ms: 380 },
  { deg: 45, ms: 300 },
  { deg: 0, ms: 480 },
];
const SWIM_MS = SWIM.reduce((t, s) => t + s.ms, 0);

/** Which frame faces you at this angle; negatives mirror the same art. */
function frameFor(deg: number, faceOn: string): { src: string; flip: boolean; turned: boolean } {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180; // → (-180, 180]
  const a = Math.abs(wrapped);
  const flip = wrapped < 0;
  if (a < 22.5) return { src: faceOn, flip: false, turned: false };
  const step = TURNS.reduce((best, t) => (Math.abs(t.deg - a) < Math.abs(best.deg - a) ? t : best));
  return { src: step.src, flip: flip && step.deg !== 180, turned: true };
}

/** Notes he lets off when poked — a practice app's bubbles. */
const NOTES = ["♪", "♫", "♩", "♬", "♪"];

/** The character in his colourway. Face-on is the true render; the black
 *  turnaround frames wear the colour as a tint. */
export function InkyImage({
  src,
  className = "",
  flipped = false,
  tinted = false,
}: {
  src: string;
  className?: string;
  flipped?: boolean;
  /** This frame is the black turnaround art and needs the colour applied. */
  tinted?: boolean;
}) {
  const way = colorway(useInkyLook((s) => s.colorway));
  return (
    <span className={["inky-img", flipped ? "is-flipped" : "", className].join(" ")}>
      <img src={src} alt="" draggable={false} />
      {tinted && way.tint && (
        <span
          className="inky-tint"
          aria-hidden="true"
          style={{
            background: way.tint,
            opacity: way.strength,
            WebkitMaskImage: `url(${src})`,
            maskImage: `url(${src})`,
          }}
        />
      )}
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
  /** Answer taps and drags (the home hero does; cameos don't). */
  interactive?: boolean;
  /** Tapping the open water around him — the way into the den. */
  onSea?: () => void;
}) {
  const stage = inkyStage(stats);
  const resting = isResting(stats);
  const way = colorway(useInkyLook((s) => s.colorway));
  const [poke, setPoke] = useState(0);
  const [swimStep, setSwimStep] = useState(-1);
  const [angle, setAngle] = useState(0);
  const [blink, setBlink] = useState(0);
  const [glancing, setGlancing] = useState(false);
  const drag = useRef<{ x: number; from: number; moved: boolean } | null>(null);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);

  const swimming = swimStep >= 0;
  const turning = Math.abs(angle) > 1;
  const busy = swimming || turning;

  // Idle life. A face that never moves reads as a mask, so he blinks every few
  // seconds and now and then glances off to the side before coming back.
  useEffect(() => {
    if (!interactive || busy || stage === "egg") return;
    let live = true;
    const idle: number[] = [];
    const schedule = (n: number) => {
      if (!live) return;
      idle.push(
        window.setTimeout(
          () => {
            if (!live) return;
            if (n % 4 === 3) {
              setGlancing(true);
              idle.push(window.setTimeout(() => setGlancing(false), 1300));
            } else {
              setBlink((b) => b + 1);
            }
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
  }, [interactive, busy, stage]);

  const onDown = (e: PointerEvent<HTMLSpanElement>) => {
    if (!interactive) return;
    drag.current = { x: e.clientX, from: angle, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMove = (e: PointerEvent<HTMLSpanElement>) => {
    const d = drag.current;
    if (!d || stage === "egg") return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < TURN_SLOP) return;
    if (!d.moved) selectionChanged();
    d.moved = true;
    setAngle(d.from + dx * TURN_RATE);
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) {
      setAngle(0); // he drifts back to face you
      return;
    }
    // a press, not a turn: he answers with a lap of the tank
    impactMedium();
    setPoke((n) => n + 1);
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    if (stage === "egg") return;
    setSwimStep(0);
    let at = 0;
    SWIM.forEach((leg, i) => {
      at += leg.ms;
      timers.current.push(
        window.setTimeout(() => setSwimStep(i + 1 < SWIM.length ? i + 1 : -1), at),
      );
    });
  };

  const style: CSSProperties = {
    ["--inky-scale" as string]: inkyScale(stats),
    ["--inky-glow" as string]: glowCharge(stats),
    // the streak, as bioluminescence rather than painted-on freckles
    ["--inky-lume" as string]: freckleCount(stats) / 14,
    ["--inky-swim-ms" as string]: `${SWIM_MS}ms`,
  };

  const view = swimming
    ? frameFor(SWIM[swimStep].deg, way.sprite)
    : glancing && !turning
      ? frameFor(45, way.sprite)
      : frameFor(angle, way.sprite);
  const reacting = poke > 0 && !turning;

  return (
    <div
      className={[
        "inky",
        `inky-${stage}`,
        resting ? "is-resting" : "",
        interactive ? "is-interactive" : "",
        turning ? "is-turning" : "",
        swimming ? "is-swimming" : "",
        className,
      ].join(" ")}
      style={style}
      onClick={onSea}
    >
      {stage === "egg" && <img className="inky-egg" src={eggShell} alt="" aria-hidden="true" />}
      <span
        className="inky-swim"
        key={swimming ? `s${poke}` : "idle"}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => {
          drag.current = null;
          setAngle(0);
        }}
        // touching HIM is playing with him — it never opens the den
        onClick={(e) => {
          e.stopPropagation();
          if (turning) e.preventDefault();
        }}
      >
        <InkyImage
          className={["inky-sprite", blink > 0 && !busy ? "is-blinking" : ""].join(" ")}
          key={`b${blink}`}
          src={view.src}
          flipped={view.flip}
          tinted={view.turned}
        />
      </span>
      {reacting && (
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
