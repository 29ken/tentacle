/**
 * Nocturne — hero: the player's own night sky.
 *
 * A base field of faint stars means night zero is still a sky, not a void;
 * every recorded take hangs a brighter star (deterministic scatter — the sky
 * only grows, it never reshuffles). The current streak is the emotional core:
 * a constellation threading its way across the lower sky, one node per day,
 * the newest node haloed. The moon waxes with the hours tier — new to full by
 * tier 6, gold-ringed past it — its terminator carved by a sky-colored disc
 * (fill --sk-sky, the contract with the skin's atmosphere), clipped to the
 * lunar disc so the dark limb reads as earthshine.
 *
 * Tier reveals: t5 meteor · t6 full moon + observatory · t7 harvest ring ·
 * t8 aurora · t9 the double-ribbon firmament.
 */
import type { HeroProps } from "../index.ts";

const BASE = 18; // always-present faint deep-field stars

interface Star {
  x: number;
  y: number;
  r: number;
  o: number;
  dim: boolean;
  tw: 0 | 1 | 2;
  spark: boolean;
}

/** Deterministic star field — a Weyl scatter, so star i is forever star i. */
function starField(earned: number): Star[] {
  const out: Star[] = [];
  for (let i = 0; i < BASE + earned; i++) {
    const cls = i % 6; // brightness class
    const dim = i < BASE;
    out.push({
      x: 10 + ((i * 0.7548776662) % 1) * 300,
      y: 8 + ((i * 0.5698402909) % 1) * 148,
      r: dim ? 0.55 + cls * 0.07 : cls < 3 ? 0.7 : cls < 5 ? 1.05 : 1.55,
      o: dim ? 0.24 : cls < 3 ? 0.45 : cls < 5 ? 0.65 : 0.92,
      dim,
      tw: !dim && i % 7 === 2 ? 1 : !dim && i % 11 === 6 ? 2 : 0,
      spark: !dim && cls === 5 && i % 4 === 3,
    });
  }
  return out;
}

/** Four-point twinkle star (concave diamond). */
function sparkPath(x: number, y: number, s: number): string {
  const w = s * 0.24;
  return (
    `M ${x} ${y - s} Q ${x + w} ${y - w} ${x + s} ${y} Q ${x + w} ${y + w} ${x} ${y + s}` +
    ` Q ${x - w} ${y + w} ${x - s} ${y} Q ${x - w} ${y - w} ${x} ${y - s} Z`
  );
}

/** The streak constellation marches across the lower sky, meandering gently —
 *  day n always lands on the same star (no reshuffle when the streak grows). */
function constellation(n: number): { x: number; y: number; r: number }[] {
  const out: { x: number; y: number; r: number }[] = [];
  for (let k = 0; k < n; k++) {
    out.push({
      x: 26 + k * 24.4,
      y: 171 + Math.sin(k * 1.65) * 11 + ((k * 5) % 3) * 2.5,
      r: 1.5 + ((k * 2) % 3) * 0.45,
    });
  }
  return out;
}

export function NocturneHero({ stats, tier }: HeroProps) {
  const earned = Math.min(Math.max(stats.runCount, stats.streak), 44);
  const field = starField(earned);
  const nodes = constellation(Math.min(stats.streak, 12));
  const newest = nodes[nodes.length - 1];
  const phase = Math.min(tier / 6, 1); // 0 = new moon, 1 = full by tier 6
  const moonR = 20 + tier * 1.5;
  const haloO = Math.min(1, 0.22 + phase * 0.5 + (tier > 6 ? 0.14 : 0));
  return (
    <svg
      className="sk-hero-svg sk-hero-nocturne"
      viewBox="0 0 320 256"
      role="img"
      aria-label={`Your sky — ${earned} stars, a ${Math.min(stats.streak, 12)}-star constellation, moon tier ${tier} of 9`}
    >
      <defs>
        <radialGradient id="noct-moonhalo" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--sk-moon-glow)" stopOpacity="0.55" />
          <stop offset="55%" stopColor="var(--sk-moon-glow)" stopOpacity="0.18" />
          <stop offset="100%" stopColor="var(--sk-moon-glow)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="noct-moon" cx="40%" cy="36%" r="72%">
          <stop offset="0%" stopColor="var(--sk-moon-hi)" />
          <stop offset="100%" stopColor="var(--sk-moon-lo)" />
        </radialGradient>
        <radialGradient id="noct-nodeglow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--sk-thread)" stopOpacity="0.9" />
          <stop offset="100%" stopColor="var(--sk-thread)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="noct-shootgrad" gradientUnits="userSpaceOnUse" x1="222" y1="20" x2="272" y2="38">
          <stop offset="0%" stopColor="var(--sk-star)" stopOpacity="0" />
          <stop offset="100%" stopColor="var(--sk-star)" stopOpacity="0.9" />
        </linearGradient>
        <linearGradient id="noct-auroragrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-aurora-a)" stopOpacity="0.85" />
          <stop offset="55%" stopColor="var(--sk-aurora-b)" stopOpacity="0.4" />
          <stop offset="100%" stopColor="var(--sk-aurora-b)" stopOpacity="0" />
        </linearGradient>
        <filter id="noct-soft" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="1.2" />
        </filter>
        <clipPath id="noct-moonclip">
          <circle r={moonR} />
        </clipPath>
      </defs>

      {/* aurora ribbon (tier 8) — doubled at tier 9, the firmament */}
      {tier >= 8 && (
        <g className="sk-noct-aurora">
          <path
            d="M -6 30 C 50 10 96 34 158 20 C 214 8 262 26 326 12 L 326 -6 L -6 -6 Z"
            fill="url(#noct-auroragrad)"
            opacity="0.5"
          />
          {tier >= 9 && (
            <path
              d="M -6 44 C 70 26 130 46 200 32 C 250 22 292 34 326 26 L 326 4 C 262 18 214 6 150 22 C 92 36 40 18 -6 34 Z"
              fill="url(#noct-auroragrad)"
              opacity="0.26"
            />
          )}
        </g>
      )}

      {/* the star field — three brightness classes, a few 4-point twinklers */}
      <g className="sk-noct-stars">
        {field.map((s, i) => {
          const cls = s.tw === 1 ? "sk-noct-tw1" : s.tw === 2 ? "sk-noct-tw2" : undefined;
          return s.spark ? (
            <path key={i} className={cls} d={sparkPath(s.x, s.y, s.r + 2.4)} fill="var(--sk-star)" opacity={s.o} />
          ) : (
            <circle
              key={i}
              className={cls}
              cx={s.x}
              cy={s.y}
              r={s.r}
              fill={s.dim ? "var(--sk-star-dim)" : "var(--sk-star)"}
              opacity={s.o}
            />
          );
        })}
      </g>

      {/* a meteor (tier 5) — surfaces briefly on a slow loop */}
      {tier >= 5 && (
        <g className="sk-noct-shoot">
          <line x1="222" y1="20" x2="272" y2="38" stroke="url(#noct-shootgrad)" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="272" cy="38" r="1.6" fill="var(--sk-star)" />
        </g>
      )}

      {/* the moon, waxing with the hours tier */}
      <g transform="translate(160 92)">
        <g opacity={haloO}>
          <circle className="sk-noct-halo" r={moonR * 2.6} fill="url(#noct-moonhalo)" />
        </g>
        <g clipPath="url(#noct-moonclip)">
          <circle r={moonR} fill="url(#noct-moon)" />
          <ellipse cx={moonR * 0.28} cy={-moonR * 0.18} rx={moonR * 0.3} ry={moonR * 0.22} fill="var(--sk-moon-maria)" opacity="0.4" />
          <ellipse cx={moonR * 0.05} cy={moonR * 0.32} rx={moonR * 0.2} ry={moonR * 0.15} fill="var(--sk-moon-maria)" opacity="0.32" />
          <ellipse cx={moonR * 0.48} cy={moonR * 0.18} rx={moonR * 0.13} ry={moonR * 0.1} fill="var(--sk-moon-maria)" opacity="0.3" />
          {/* soft terminator: a sky-colored disc slides off as the moon waxes;
              its 6% shortfall is the earthshine on the dark limb */}
          {phase < 1 && (
            <circle
              cx={-moonR * 2.3 * phase}
              r={moonR * 1.06}
              fill="var(--sk-sky)"
              opacity="0.94"
              filter="url(#noct-soft)"
            />
          )}
        </g>
        {/* past full (tier 7+): the harvest ring */}
        {tier > 6 && (
          <g>
            <circle r={moonR + 6.5} fill="none" stroke="var(--sk-ring)" strokeWidth="1.1" opacity="0.55" />
            <circle r={moonR + 10.5} fill="none" stroke="var(--sk-ring)" strokeWidth="0.6" opacity="0.28" />
          </g>
        )}
      </g>

      {/* the streak constellation — over the halo, so it stays crisp */}
      {newest && (
        <g className="sk-noct-thread">
          {nodes.length >= 2 && (
            <polyline
              points={nodes.map((p) => `${p.x},${p.y}`).join(" ")}
              fill="none"
              stroke="var(--sk-thread)"
              strokeWidth="0.7"
              strokeLinejoin="round"
              opacity="0.55"
            />
          )}
          {nodes.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={p.r} fill="var(--sk-star)" opacity="0.95" />
          ))}
          <circle className="sk-noct-node" cx={newest.x} cy={newest.y} r={newest.r + 4} fill="url(#noct-nodeglow)" />
        </g>
      )}

      {/* horizon: two hill layers, a lake glint between, the observatory (tier 6) */}
      <path
        d="M 0 224 C 46 206 92 202 132 214 C 176 227 224 208 268 212 C 288 214 306 218 320 214 L 320 256 L 0 256 Z"
        fill="var(--sk-hill)"
        opacity="0.9"
      />
      <ellipse className="sk-noct-lake" cx="160" cy="227" rx="36" ry="2.2" fill="var(--sk-lake)" />
      <path
        d="M 0 242 C 60 226 118 224 176 234 C 226 242 276 228 320 233 L 320 256 L 0 256 Z"
        fill="var(--sk-hill-near)"
      />
      {tier >= 6 && (
        <g transform="translate(258 235)">
          <path d="M -7 0 L -7 -4 A 7 7 0 0 1 7 -4 L 7 0 Z" fill="var(--sk-hill-near)" />
          <rect x="-1" y="-12" width="2" height="4.5" rx="1" fill="var(--sk-hill-near)" />
          <circle cx="3.2" cy="-2.6" r="0.9" fill="var(--sk-iris-b)" opacity="0.9" />
        </g>
      )}
    </svg>
  );
}
