/**
 * Inky — The Deep's hero: the Tentacle octopus as a designer vinyl toy,
 * standing in a real dark ocean. Six editions of one locked character
 * (skins/deep/inkyStages): the capsule egg, Inklet, settler, juvenile, grown,
 * and Deep Inky — the 200-hour glow-in-the-dark colorway.
 *
 * The face is the character sheet and never escalates: two big white eyes
 * (left a touch larger, pupils offset low-center), one short thick smile,
 * two gold cheek dots. Cuteness lives in the locked design; the serious water
 * around him is what keeps it premium.
 *
 * Data contract (the one rule): lifetime hours → edition; today's minutes →
 * glow charge; streak → freckles. Scores never reach this component.
 */
import { useState } from "react";
import type { HeroProps } from "../index.ts";
import { freckleCount, glowCharge, inkyScale, inkyStage, isResting } from "./inkyStages.ts";
import { InkyHero3D } from "./three/InkyHero3D.tsx";

/** Deterministic freckle spots across the dome (golden-angle — a new streak
 *  day adds one without reshuffling the rest). */
function freckles(n: number): { x: number; y: number; r: number }[] {
  const out: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = i * 2.399963;
    const d = 14 + 9.5 * Math.sqrt(i);
    const x = Math.cos(a) * d;
    const y = -34 - Math.sin(a) * d * 0.42;
    out.push({ x, y: Math.min(y, -16), r: 1.6 + (i % 3) * 0.5 });
  }
  return out;
}

/** The locked face — shared by every edition, scaled with the body. */
function Face({ awake }: { awake: boolean }) {
  return (
    <g className="inky-face">
      {/* eyes: left slightly larger, pupils low-center (the character sheet) */}
      <circle cx="-15" cy="-12" r="11.5" fill="var(--inky-eye)" />
      <circle cx="16" cy="-13" r="10.2" fill="var(--inky-eye)" />
      {awake ? (
        <>
          <circle className="inky-pupil" cx="-11.5" cy="-11" r="5" fill="var(--inky-pupil)" />
          <circle className="inky-pupil" cx="12.8" cy="-12" r="4.5" fill="var(--inky-pupil)" />
        </>
      ) : (
        <>
          {/* asleep: soft closed lids over the whites */}
          <path d="M -21 -12 q 6 5 12 0" stroke="var(--inky-pupil)" strokeWidth="2.6" strokeLinecap="round" fill="none" />
          <path d="M 10 -13 q 6 5 12 0" stroke="var(--inky-pupil)" strokeWidth="2.4" strokeLinecap="round" fill="none" />
        </>
      )}
      {/* the smile — one short thick stroke, never wider */}
      <path d="M -8 6 q 8 7 16 0" stroke="var(--inky-eye)" strokeWidth="5" strokeLinecap="round" fill="none" />
      {/* gold cheeks */}
      <circle cx="-31" cy="-1" r="5.4" fill="var(--inky-cheek)" />
      <circle cx="32" cy="-2" r="5" fill="var(--inky-cheek)" />
    </g>
  );
}

/** The vinyl body — dome + six stubby capsule arms. One soft specular carries
 *  the toy material; everything else is the two-stop vinyl gradient. */
export function InkyBody({ awake = true, freckleN = 0 }: { awake?: boolean; freckleN?: number }) {
  return (
    <g className="inky-body">
      {/* arms behind the dome */}
      <g fill="var(--inky-arm)">
        <path d="M -34 18 q -20 5 -27 21 q -2 7 5 8 q 6 1 9 -5 q 5 -13 19 -16 Z" />
        <path d="M 34 18 q 20 5 27 21 q 2 7 -5 8 q -6 1 -9 -5 q -5 -13 -19 -16 Z" />
        <path d="M -22 24 q -10 13 -9 28 q 0 7 7 6 q 6 -1 6 -8 q 0 -12 7 -22 Z" />
        <path d="M 22 24 q 10 13 9 28 q 0 7 -7 6 q -6 -1 -6 -8 q 0 -12 -7 -22 Z" />
        <path d="M -8 27 q -3 15 2 26 q 3 6 9 3 q 5 -3 3 -9 q -4 -9 -3 -20 Z" />
        <path d="M 8 27 q 3 15 -2 26 q -3 6 -9 3 q -5 -3 -3 -9 q 4 -9 3 -20 Z" />
      </g>
      {/* the dome */}
      <path
        d="M 0 -46 C 27 -46 42 -26 41 -6 C 40 14 24 25 0 25 C -24 25 -40 14 -41 -6 C -42 -26 -27 -46 0 -46 Z"
        fill="var(--inky-vinyl)"
      />
      {/* one soft specular — the vinyl sheen */}
      <ellipse cx="-13" cy="-30" rx="15" ry="7.5" fill="#ffffff" opacity="0.08" />
      {/* streak freckles (Deep Inky's colorway grows from these) */}
      <g className="inky-freckles">
        {freckles(freckleN).map((f, i) => (
          <circle
            key={i}
            className="inky-freckle"
            style={{ animationDelay: `-${(i * 1.7) % 9}s` }}
            cx={f.x}
            cy={f.y}
            r={f.r}
            fill="var(--inky-freckle)"
          />
        ))}
      </g>
      <Face awake={awake} />
    </g>
  );
}

/** The pre-hatch edition: a toy-capsule egg with Inklet curled inside. */
function Egg() {
  return (
    <g className="inky-egg">
      <ellipse cx="0" cy="0" rx="30" ry="38" fill="var(--sk-egg-shell)" stroke="var(--sk-egg-rim)" strokeWidth="2" />
      <ellipse cx="-9" cy="-14" rx="9" ry="14" fill="#ffffff" opacity="0.1" />
      <g transform="translate(0 6) scale(0.5)">
        <path
          d="M 0 -30 C 18 -30 28 -17 27 -4 C 26 9 16 16 0 16 C -16 16 -26 9 -27 -4 C -28 -17 -18 -30 0 -30 Z"
          fill="var(--inky-vinyl)"
        />
        <circle cx="-8" cy="-8" r="6" fill="var(--inky-eye)" opacity="0.9" />
        <circle cx="9" cy="-9" r="5.4" fill="var(--inky-eye)" opacity="0.9" />
        <path d="M -13 -8 q 5 4 10 0 M 4 -9 q 5 4 10 0" stroke="var(--inky-pupil)" strokeWidth="2" strokeLinecap="round" fill="none" />
      </g>
      <circle className="inky-egg-pulse" cx="0" cy="0" r="44" fill="none" stroke="var(--sk-egg-rim)" strokeWidth="1" />
    </g>
  );
}

/** The hero — real-time 3D when WebGL is willing, the SVG scene otherwise. */
export function InkyHero({ stats, tier }: HeroProps) {
  const [svg, setSvg] = useState(false);
  if (svg) return <InkyHeroSvg stats={stats} tier={tier} />;
  return (
    <div className="inky3d-frame">
      <InkyHero3D stats={stats} onUnavailable={() => setSvg(true)} />
    </div>
  );
}

export function InkyHeroSvg({ stats, tier }: HeroProps) {
  const stage = inkyStage(stats);
  const scale = inkyScale(stats);
  const resting = isResting(stats);
  const glow = glowCharge(stats);
  const freckleN = freckleCount(stats);
  return (
    <svg
      className={`sk-hero-svg sk-hero-deep inky-stage-${stage}`}
      viewBox="0 0 320 256"
      role="img"
      aria-label={
        stage === "egg"
          ? "An egg in the den — practice to hatch it"
          : `Inky — ${stage}${resting ? ", sleeping" : ""}`
      }
    >
      {/* water: light shafts + drifting motes ride on the skin's tokens */}
      <g className="inky-rays" opacity="0.3">
        <polygon points="92,0 122,0 80,170 60,170" fill="var(--sk-ray)" opacity="0.5" />
        <polygon points="180,0 210,0 240,170 214,170" fill="var(--sk-ray)" opacity="0.35" />
      </g>

      {/* glow halo — today's practice, charging */}
      <ellipse cx="160" cy="132" rx={86 + tier * 3} ry={64 + tier * 2} fill="var(--sk-hero-glow)" opacity={0.06 + glow * 0.12} />

      <g transform={`translate(160 ${stage === "egg" ? 138 : 142})`}>
        {/* bob (outer, animated) → stage scale (static) → breathe (inner, animated) */}
        <g className={resting ? "inky-idle inky-resting" : "inky-idle"}>
          <g transform={`scale(${scale})`}>
            {stage === "egg" ? <Egg /> : <InkyBody awake={!resting} freckleN={freckleN} />}
          </g>
        </g>
      </g>

      {/* the ledge he stands on */}
      <path d="M 46 216 Q 160 202 274 214" fill="none" stroke="var(--sk-floor)" strokeWidth="3" strokeLinecap="round" opacity="0.7" />
      <ellipse cx="160" cy="222" rx="92" ry="7" fill="var(--sk-hero-glow)" opacity="0.07" />
    </svg>
  );
}
