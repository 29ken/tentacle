/**
 * Inky — Ken's own toy renders, made to live.
 *
 * The sprite is the character; everything animate is the app's doing:
 *
 *   idle     a slow swim — buoyant drift with a jet-pulse every few cycles
 *   poke     he squashes, blinks, breaks into a wider grin, and a few musical
 *            notes rise off him (this is a practice app; he answers in music)
 *   drag     pull sideways and he turns — the turnaround views, mirrored for
 *            the other side, so you can look him over front to profile
 *
 * The face overlay is aligned to each render's *measured* eye and smile
 * positions (FACES below), so the blink and the grin land on the real
 * features instead of floating over them.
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
import inkyGrown from "./img/inky.webp";
import inkyJuvenile from "./img/inky-front.webp";
import inkyTurn45 from "./img/inky-3q.webp";
import inkyTurn90 from "./img/inky-side.webp";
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

/** A feature box on a sprite, as fractions of that render's own frame. */
interface Feature {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Face {
  eyes: [Feature, Feature];
  smile: Feature;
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
    smile: { x: 0.517, y: 0.457, w: 0.159, h: 0.179 },
    lid: ["#1b1916", "#3a3633"],
  },
  juvenile: {
    eyes: [
      { x: 0.358, y: 0.314, w: 0.167, h: 0.171 },
      { x: 0.662, y: 0.32, w: 0.162, h: 0.166 },
    ],
    smile: { x: 0.52, y: 0.476, w: 0.208, h: 0.213 },
    lid: ["#23211d", "#3d3b37"],
  },
  inklet: {
    eyes: [
      { x: 0.413, y: 0.302, w: 0.168, h: 0.172 },
      { x: 0.692, y: 0.296, w: 0.126, h: 0.129 },
    ],
    smile: { x: 0.581, y: 0.465, w: 0.189, h: 0.193 },
    lid: ["#3a3633", "#28211c"],
  },
};
FACES.deep = FACES.grown;
FACES.settler = FACES.inklet;

/** Past this much drag the tap is a turn, not a press. */
const TURN_SLOP = 10;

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

export function InkySprite({
  stats,
  className = "",
  interactive = false,
}: {
  stats: HeroProps["stats"];
  className?: string;
  /** Answer taps and drags (the home hero does; cameos don't). */
  interactive?: boolean;
}) {
  const stage = inkyStage(stats);
  const resting = isResting(stats);
  const face = FACES[stage];
  // A counter, not a flag: poking again mid-answer restarts the reaction.
  const [poke, setPoke] = useState(0);
  const [angle, setAngle] = useState(0);
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);

  const canTurn = interactive && stage !== "egg" && stage !== "inklet" && stage !== "settler";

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
    // a press, not a turn: he answers
    impactMedium();
    setPoke((n) => n + 1);
  };

  const style: CSSProperties = {
    ["--inky-scale" as string]: inkyScale(stats),
    ["--inky-glow" as string]: glowCharge(stats),
    // the streak, as bioluminescence rather than painted-on freckles
    ["--inky-lume" as string]: freckleCount(stats) / 14,
  };
  const view = canTurn ? turnFrame(angle, INKY_SPRITE[stage]) : { src: INKY_SPRITE[stage], flip: false };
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
        className,
      ].join(" ")}
      style={style}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => {
        drag.current = null;
        setAngle(0);
      }}
      // a turn must not also open the den
      onClickCapture={(e) => {
        if (turning) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
    >
      {stage === "egg" && <img className="inky-egg" src={eggShell} alt="" aria-hidden="true" />}
      <span className="inky-swim">
        <img
          key={poke}
          className={["inky-sprite", reacting ? "is-poked" : "", view.flip ? "is-flipped" : ""].join(" ")}
          src={view.src}
          alt=""
          draggable={false}
        />
        {/* the reaction, aligned to this render's own features */}
        {face && reacting && (
          <span className="inky-face" key={`f${poke}`} aria-hidden="true">
            {face.eyes.map((eye, i) => (
              <span
                key={i}
                className="inky-lid"
                style={{
                  left: `${(eye.x - eye.w / 2) * 100}%`,
                  top: `${(eye.y - eye.h / 2) * 100}%`,
                  width: `${eye.w * 100}%`,
                  height: `${eye.h * 100}%`,
                  background: `linear-gradient(180deg, ${face.lid[0]}, ${face.lid[1]})`,
                }}
              />
            ))}
            <svg
              className="inky-grin"
              viewBox="-50 -30 100 60"
              style={{
                left: `${(face.smile.x - face.smile.w * 0.85) * 100}%`,
                top: `${(face.smile.y - face.smile.h * 0.5) * 100}%`,
                width: `${face.smile.w * 1.7 * 100}%`,
                height: `${face.smile.h * 1.15 * 100}%`,
              }}
            >
              <path
                d="M -34 -12 Q 0 26 34 -12"
                fill="none"
                stroke="#f3f5f7"
                strokeWidth="15"
                strokeLinecap="round"
              />
            </svg>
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

export function InkyHero({ stats }: HeroProps) {
  return <InkySprite stats={stats} className="inky-hero" interactive />;
}
