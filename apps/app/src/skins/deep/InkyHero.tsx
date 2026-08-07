/**
 * Inky — Ken's own toy renders, made to live and made yours.
 *
 *   idle     a slow swim, plus he blinks and glances aside so he never stares
 *   poke     he swims a lap on the spot, trailing musical notes — a tap is a
 *            swim, never a twirl
 *   drag     your finger drives his angle directly, all the way round to his
 *            back, and he KEEPS the pose you leave him in
 *
 * One render family throughout: a face-on photograph per colourway plus a
 * black turnaround, mirrored for the other half of the circle. Any angle is a
 * cross-fade of its two neighbouring frames, so a swipe is continuous rather
 * than a slideshow. A coloured Inky mid-turn wears his hue as a tint over the
 * black frames; face-on he is always the true render.
 *
 * Data contract unchanged: hours → size, today's minutes → glow, streak →
 * bioluminescence. Scores never reach here.
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { HeroProps } from "../index.ts";
import { impactMedium, selectionChanged } from "../../ui/haptics.ts";
import { freckleCount, glowCharge, inkyScale, inkyStage, isResting } from "./inkyStages.ts";
import { EYES, colorway, useInkyLook } from "./useInkyLook.ts";
import eggShell from "./img/egg.webp";
import tn20 from "./img/tn-1.webp";
import tn70 from "./img/tn-2.webp";
import tn95 from "./img/tn-6.webp";
import tn125 from "./img/tn-5.webp";
import tn180 from "./img/tn-4.webp";

/** The turnaround at the angles the art actually holds — measured from where
 *  each frame's eye-whites sit, not assumed to be evenly spaced. 0° (facing
 *  you) is the colourway's own render, so it is filled in per colour. */
const TURNS: { deg: number; src: string | null }[] = [
  { deg: 0, src: null },
  { deg: 20, src: tn20 },
  { deg: 70, src: tn70 },
  { deg: 95, src: tn95 },
  { deg: 125, src: tn125 },
  { deg: 180, src: tn180 },
];

/** Past this much drag the tap is a turn, not a press. */
const TURN_SLOP = 10;
/** Degrees turned per pixel dragged — a comfortable full spin in one swipe. */
const TURN_RATE = 0.9;

/** How long the swim burst runs (the CSS path is timed to it). */
const SWIM_MS = 1900;

export interface Pose {
  src: string;
  flip: boolean;
  /** This frame is black turnaround art and needs the colour applied. */
  turned: boolean;
}

/**
 * Blending only tells the truth when the two frames are nearly the same view.
 * Across a wide gap it doubles his face — you see three or four eyes — so past
 * this many degrees apart we cut sharply to the nearer frame instead.
 * (Denser turnaround art shrinks every gap below this and the whole spin
 * becomes a true cross-fade.)
 */
export const BLEND_MAX_GAP = 24;

/**
 * The pose at an angle: the two frames either side of it and how far between
 * them we are. Adjacent frames close together are cross-faded; frames far
 * apart are cut between, because a blend of two different faces is a ghost.
 */
export function poseFor(deg: number, faceOn: string): { a: Pose; b: Pose; t: number; gap: number } {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180; // → (-180, 180]
  const mag = Math.abs(wrapped);
  const flip = wrapped < 0;
  const frame = (i: number): Pose => {
    const step = TURNS[Math.max(0, Math.min(TURNS.length - 1, i))];
    return {
      src: step.src ?? faceOn,
      // the back view is symmetric, and 0° is the true render — neither mirrors
      flip: flip && step.src != null && step.deg !== 180,
      turned: step.src != null,
    };
  };
  let i = TURNS.findIndex((t) => t.deg > mag);
  if (i < 0) {
    const last = frame(TURNS.length - 1);
    return { a: last, b: last, t: 0, gap: 0 };
  }
  if (i === 0) i = 1;
  const lo = TURNS[i - 1].deg;
  const hi = TURNS[i].deg;
  const gap = hi - lo;
  const t = (mag - lo) / gap;
  // too far apart to blend honestly → snap to whichever frame is nearer
  if (gap > BLEND_MAX_GAP) {
    const near = frame(t < 0.5 ? i - 1 : i);
    return { a: near, b: near, t: 0, gap };
  }
  return { a: frame(i - 1), b: frame(i), t, gap };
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
  style,
}: {
  src: string;
  className?: string;
  flipped?: boolean;
  /** This frame is the black turnaround art and needs the colour applied. */
  tinted?: boolean;
  style?: CSSProperties;
}) {
  const way = colorway(useInkyLook((s) => s.colorway));
  return (
    <span className={["inky-img", flipped ? "is-flipped" : "", className].join(" ")} style={style}>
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
  const [swimming, setSwimming] = useState(false);
  // The angle he is LEFT at — a swipe poses him and he stays posed.
  const [angle, setAngle] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [blink, setBlink] = useState(0);
  const [glancing, setGlancing] = useState(false);
  const drag = useRef<{ x: number; from: number; moved: boolean } | null>(null);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);

  const posed = Math.abs(((((angle + 180) % 360) + 360) % 360) - 180) > 6;
  const busy = swimming || dragging;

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
            if (n % 4 === 3 && !posed) {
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
  }, [interactive, busy, stage, posed]);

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
    if (!d.moved) {
      selectionChanged();
      setDragging(true);
    }
    d.moved = true;
    // the finger drives the angle directly, wherever it goes
    setAngle(d.from + dx * TURN_RATE);
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) {
      // he stays exactly where you left him — no snapping back
      setDragging(false);
      return;
    }
    // a press, not a turn: he swims a lap WITHOUT rotating (Ken's rule — a
    // tap is a swim, never a twirl), so he keeps whatever pose he is in
    impactMedium();
    setPoke((n) => n + 1);
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    if (stage === "egg") return;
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

  const pose = poseFor(glancing && !posed ? 20 : angle, way.sprite);
  const faceOn = !pose.a.turned && pose.t < 0.5;
  const eyes = EYES[way.eyeKey];
  const reacting = poke > 0 && !dragging;

  return (
    <div
      className={[
        "inky",
        `inky-${stage}`,
        resting ? "is-resting" : "",
        interactive ? "is-interactive" : "",
        dragging ? "is-turning" : "",
        posed ? "is-posed" : "",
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
          if (dragging) e.preventDefault();
        }}
      >
        {/* two neighbouring frames, cross-faded: that is what makes a swipe
            read as one continuous turn instead of a slideshow */}
        <InkyImage className="inky-sprite" src={pose.a.src} flipped={pose.a.flip} tinted={pose.a.turned} />
        {pose.t > 0.001 && (
          <InkyImage
            className="inky-sprite is-blend"
            style={{ opacity: pose.t }}
            src={pose.b.src}
            flipped={pose.b.flip}
            tinted={pose.b.turned}
          />
        )}
        {/* he blinks — the lids sit on his own measured eyes */}
        {eyes && faceOn && blink > 0 && !busy && (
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
