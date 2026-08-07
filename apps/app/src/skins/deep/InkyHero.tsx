/**
 * Inky — Ken's own toy renders, made to live and made yours.
 *
 * The sprite is the character; the app supplies everything animate:
 *
 *   idle     a slow swim — buoyant drift with a jet-pulse every few cycles
 *   poke     he darts off in a short loop (the turnaround views played as a
 *            swim cycle), comes back delighted, and lets off musical notes
 *   drag     pull sideways and he turns, front through profile, either flank
 *
 * And made yours: a colourway tints the vinyl (a screen blend masked to his
 * silhouette, so black lifts toward the hue while the white eyes and gold
 * cheeks stay themselves) and a chosen expression is the face he wears at
 * rest. See useInkyLook.
 *
 * Data contract unchanged: hours → edition + scale, today's minutes → glow,
 * streak → bioluminescence. Scores never reach here.
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { HeroProps } from "../index.ts";
import { impactMedium, selectionChanged } from "../../ui/haptics.ts";
import {
  freckleCount,
  glowCharge,
  inkyScale,
  inkyStage,
  isResting,
  type InkyStage,
} from "./inkyStages.ts";
import { colorway, useInkyLook, type FaceId } from "./useInkyLook.ts";
import inkyGrown from "./img/inky.webp";
import inkyJuvenile from "./img/inky-front.webp";
import inkyTurn45 from "./img/inky-3q.webp";
import inkyTurn90 from "./img/inky-side.webp";
import inkletSprite from "./img/inklet.webp";
import eggShell from "./img/egg.webp";
import faceNormal from "./img/face-normal.webp";
import faceGrin from "./img/face-grin.webp";
import faceWink from "./img/face-wink.webp";
import faceSurprised from "./img/face-surprised.webp";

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

/** The expression renders. "normal" keeps the high-resolution hero shot. */
export const FACE_SPRITE: Record<FaceId, string> = {
  normal: faceNormal,
  grin: faceGrin,
  wink: faceWink,
  surprised: faceSurprised,
};

/** A feature box on a sprite, as fractions of that render's own frame. */
interface Feature {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Face {
  eyes: [Feature, Feature];
  /** Lid tone sampled from the dome just above each eye. */
  lid: [string, string];
}

/** Measured off the renders themselves — see the eye-finder in the job notes. */
const FACES: Partial<Record<InkyStage, Face>> = {
  grown: {
    eyes: [
      { x: 0.388, y: 0.344, w: 0.135, h: 0.152 },
      { x: 0.628, y: 0.321, w: 0.125, h: 0.141 },
    ],
    lid: ["#1b1916", "#3a3633"],
  },
  juvenile: {
    eyes: [
      { x: 0.358, y: 0.314, w: 0.167, h: 0.171 },
      { x: 0.662, y: 0.32, w: 0.162, h: 0.166 },
    ],
    lid: ["#23211d", "#3d3b37"],
  },
  inklet: {
    eyes: [
      { x: 0.413, y: 0.302, w: 0.168, h: 0.172 },
      { x: 0.692, y: 0.296, w: 0.126, h: 0.129 },
    ],
    lid: ["#3a3633", "#28211c"],
  },
};
FACES.deep = FACES.grown;
FACES.settler = FACES.inklet;

/** Past this much drag the tap is a turn, not a press. */
const TURN_SLOP = 10;

/** The swim burst a poke sets off: which view, and for how long. */
const SWIM: { src: string; flip: boolean; ms: number }[] = [
  { src: inkyTurn45, flip: false, ms: 340 }, // he turns away
  { src: inkyTurn90, flip: false, ms: 520 }, // and swims off
  { src: inkyTurn45, flip: true, ms: 420 }, // banks around
  { src: faceGrin, flip: false, ms: 720 }, // and comes back delighted
];
const SWIM_MS = SWIM.reduce((t, s) => t + s.ms, 0);

/** Which view faces you at this turn angle (negatives mirror the same art). */
function turnFrame(angle: number, base: string): { src: string; flip: boolean } {
  const a = Math.abs(angle);
  const flip = angle < 0;
  if (a < 18) return { src: base, flip: false };
  if (a < 58) return { src: inkyTurn45, flip };
  return { src: inkyTurn90, flip };
}

/** Notes he lets off when poked — a practice app's bubbles. */
const NOTES = ["♪", "♫", "♩", "♬", "♪"];

/** The character plus his colourway — one place so the den, the ceremony and
 *  the hero all wear the same tint. */
export function InkyImage({
  src,
  className = "",
  flipped = false,
}: {
  src: string;
  className?: string;
  flipped?: boolean;
}) {
  const look = useInkyLook((s) => s.colorway);
  const way = colorway(look);
  return (
    <span className={["inky-img", flipped ? "is-flipped" : "", className].join(" ")}>
      <img src={src} alt="" draggable={false} />
      {way.tint && (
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
  const eyes = FACES[stage];
  const chosenFace = useInkyLook((s) => s.face);
  // A counter, not a flag: poking again mid-swim restarts the burst.
  const [poke, setPoke] = useState(0);
  const [swimStep, setSwimStep] = useState(-1);
  const [angle, setAngle] = useState(0);
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);

  // Idle life. A face that never moves reads as a mask, so he blinks every
  // few seconds and occasionally glances off to the side before coming back.
  const [blink, setBlink] = useState(0);
  const [glancing, setGlancing] = useState(false);
  const busy = swimStep >= 0 || Math.abs(angle) > 1;
  useEffect(() => {
    if (!interactive || busy) return;
    let live = true;
    const idleTimers: number[] = [];
    const schedule = () => {
      if (!live) return;
      // 3.5–8s apart, and every fourth-ish look is a glance rather than a blink
      const gap = 3500 + ((Date.now() >> 7) % 4500);
      idleTimers.push(
        window.setTimeout(() => {
          if (!live) return;
          if (Date.now() % 4 === 0) {
            setGlancing(true);
            idleTimers.push(window.setTimeout(() => setGlancing(false), 1200));
          } else {
            setBlink((n) => n + 1);
          }
          schedule();
        }, gap),
      );
    };
    schedule();
    return () => {
      live = false;
      idleTimers.forEach(window.clearTimeout);
    };
  }, [interactive, busy]);

  // Turn art exists only for the bigger editions; the swim itself is motion,
  // so EVERY edition gets it (an inklet darts about without changing view).
  const canTurn = interactive && stage !== "egg" && stage !== "inklet" && stage !== "settler";
  const canSwim = interactive && stage !== "egg";

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!interactive) return;
    drag.current = { x: e.clientX, moved: false };
    if (canTurn) e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !canTurn) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < TURN_SLOP) return;
    if (!d.moved) selectionChanged();
    d.moved = true;
    setAngle(Math.max(-90, Math.min(90, dx * 0.55)));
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
    if (!canSwim) return;
    setSwimStep(0);
    if (!canTurn) {
      // no turnaround art for this edition — hold his one view for the lap
      timers.current.push(window.setTimeout(() => setSwimStep(-1), SWIM_MS));
      return;
    }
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

  // At rest he wears the face you chose; mid-swim the burst drives the view;
  // a drag turns him. ("normal" keeps the high-resolution hero render.)
  const restSprite =
    (stage === "grown" || stage === "deep") && chosenFace !== "normal"
      ? FACE_SPRITE[chosenFace]
      : INKY_SPRITE[stage];
  const swimming = swimStep >= 0;
  const view = swimming
    ? canTurn
      ? SWIM[swimStep]
      : { src: restSprite, flip: false }
    : canTurn
      ? glancing && Math.abs(angle) < 1
        ? { src: inkyTurn45, flip: false } // a look off to the side
        : turnFrame(angle, restSprite)
      : { src: restSprite, flip: false };
  const turning = Math.abs(angle) > 1;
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
        <InkyImage className="inky-sprite" src={view.src} flipped={view.flip} />
        {/* the blink, aligned to this render's own eyes (rest view only) */}
        {eyes && (reacting || blink > 0) && !swimming && !glancing && (
          <span className="inky-face" key={`f${poke}-${blink}`} aria-hidden="true">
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
