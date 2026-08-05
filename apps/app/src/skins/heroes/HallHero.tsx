/**
 * After Hours — hero: a violin alone under the spotlight.
 *
 * The house has gone home; the instrument waits upright on the boards. The
 * streak feeds the lamp (beam intensity, dust hanging in the light); the hours
 * tier builds the house around it: more boards, the polish reflection, a music
 * stand, the balcony and a chandelier glint, a crossing follow-spot, and at
 * last the gold-edged curtains. Every pixel is a pure function of the props —
 * all idle motion lives in hall.css. In the matinee (light variant) the same
 * stage is lit by a tall window shaft instead of the lamp: the CSS swaps the
 * `.sk-hall-cone` / `.sk-hall-shaft` groups per variant.
 */
import type { HeroProps } from "../index.ts";

/** Dust hanging in the light — a deterministic lattice inside the beam, so a
 *  longer streak adds motes without reshuffling the ones already drifting. */
function motes(n: number): { x: number; y: number; r: number; o: number }[] {
  const out: { x: number; y: number; r: number; o: number }[] = [];
  for (let i = 0; i < n; i++) {
    const y = 28 + ((i * 53) % 148);
    const t = (y + 4) / 202; // 0 at the lamp, 1 at the boards
    const half = (10 + 36 * t) * 0.88; // keep inside the cone
    const x = 160 + (((i * 73) % 100) / 50 - 1) * half;
    out.push({ x, y, r: 0.7 + (i % 3) * 0.45, o: 0.3 + (i % 4) * 0.14 });
  }
  return out;
}

/** Body outline — bouts, pinched waist, corner points. A stage silhouette
 *  seen from the mezzanine, not a luthier's diagram. */
const BODY =
  "M 0 -46 C 15 -46 26 -38 27 -26 C 27.5 -18 23 -12 17.5 -8.5 " +
  "C 12.5 -5.5 12.5 6 18 10 C 25 14 31 20 31.5 30 C 32 42 20 50 0 50 " +
  "C -20 50 -32 42 -31.5 30 C -31 20 -25 14 -18 10 C -12.5 6 -12.5 -5.5 -17.5 -8.5 " +
  "C -23 -12 -27.5 -18 -27 -26 C -26 -38 -15 -46 0 -46 Z";

export function HallHero({ stats, tier }: HeroProps) {
  const beam = Math.min(1, 0.45 + stats.streak * 0.035); // lamp intensity
  const pool = 56 + tier * 9; // lit pool radius — a bigger house, a bigger stage
  const dust = motes(Math.min(4 + Math.floor(stats.streak * 0.8), 16));
  return (
    <svg
      className="sk-hero-svg sk-hero-hall"
      viewBox="0 0 320 256"
      role="img"
      aria-label={`Your stage — tier ${tier} of 9`}
    >
      <defs>
        <linearGradient id="hall-beam" x1="0.5" y1="0" x2="0.5" y2="1">
          <stop offset="0%" stopColor="var(--sk-spot)" stopOpacity="0.55" />
          <stop offset="70%" stopColor="var(--sk-spot)" stopOpacity="0.16" />
          <stop offset="100%" stopColor="var(--sk-spot)" stopOpacity="0.02" />
        </linearGradient>
        <linearGradient id="hall-beamcore" x1="0.5" y1="0" x2="0.5" y2="1">
          <stop offset="0%" stopColor="var(--sk-spot)" stopOpacity="0.9" />
          <stop offset="100%" stopColor="var(--sk-spot)" stopOpacity="0.1" />
        </linearGradient>
        <radialGradient id="hall-pool" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--sk-spot)" stopOpacity="0.6" />
          <stop offset="45%" stopColor="var(--sk-spot)" stopOpacity="0.26" />
          <stop offset="100%" stopColor="var(--sk-spot)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="hall-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-wood-hi)" />
          <stop offset="100%" stopColor="var(--sk-wood-lo)" />
        </linearGradient>
        <linearGradient id="hall-curtain" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-curtain-hi)" />
          <stop offset="100%" stopColor="var(--sk-curtain-lo)" />
        </linearGradient>
        <filter id="hall-soft" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="1.1" />
        </filter>

        {/* the instrument — defined once, drawn twice (stage + polish) */}
        <g id="hall-violin" transform="translate(160 138)">
          <rect x="-3" y="-86" width="6" height="48" rx="2" fill="url(#hall-body)" />
          <polygon points="-2.2,-88 2.2,-88 3.2,-24 -3.2,-24" fill="var(--sk-fhole)" />
          <circle cx="-5.6" cy="-81" r="1.6" fill="var(--sk-fhole)" />
          <circle cx="5.6" cy="-77" r="1.6" fill="var(--sk-fhole)" />
          <path
            d="M 0 -86 c -1.5 -6 2 -11 6.5 -10.5 c 4 0.4 5 5.5 1.5 7 c 2 -3 0 -6 -3 -5.2"
            fill="none"
            stroke="var(--sk-wood-hi)"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path d={BODY} fill="url(#hall-body)" stroke="var(--sk-wood-lo)" strokeWidth="0.8" />
          {/* varnish sheen where the light lands */}
          <ellipse cx="-9" cy="-29" rx="8.5" ry="4.6" fill="var(--sk-spot)" opacity={0.2 * beam} />
          {/* f-holes */}
          <g stroke="var(--sk-fhole)" strokeWidth="1.7" fill="none" strokeLinecap="round">
            <path d="M -12.5 -4 C -15 2 -14.5 9 -11 14" />
            <path d="M 12.5 -4 C 15 2 14.5 9 11 14" />
          </g>
          <g fill="var(--sk-fhole)">
            <circle cx="-12.7" cy="-4.5" r="1.15" />
            <circle cx="-10.8" cy="14.3" r="1.15" />
            <circle cx="12.7" cy="-4.5" r="1.15" />
            <circle cx="10.8" cy="14.3" r="1.15" />
          </g>
          {/* bridge, tailpiece, strings */}
          <path d="M -7.5 19 L 7.5 19 L 6 13.5 L -6 13.5 Z" fill="var(--sk-bridge)" opacity="0.9" />
          <path d="M -4.6 46 L 4.6 46 L 2.9 24 L -2.9 24 Z" fill="var(--sk-fhole)" />
          <g stroke="var(--sk-strings)" strokeWidth="0.7" opacity="0.85">
            <line x1="-1.1" y1="-86" x2="-1.7" y2="24" />
            <line x1="1.1" y1="-86" x2="1.7" y2="24" />
          </g>
          {/* rim light from the beam */}
          <g stroke="var(--sk-spot)" fill="none" strokeLinecap="round" opacity={beam}>
            <path d="M -1 -46 C -16 -46 -26 -38 -27 -26" strokeWidth="1.3" />
            <path d="M 1 -46 C 16 -46 26 -38 27 -26" strokeWidth="1.1" opacity="0.55" />
            <path d="M -18 10 C -25 14 -31 20 -31.5 30" strokeWidth="1" opacity="0.5" />
            <path d="M 2 -96 c 3 0.5 4 3.5 2.5 5.5" strokeWidth="1" opacity="0.7" />
          </g>
        </g>
      </defs>

      {/* the far house — balcony rail + a chandelier glint (tier ≥ 6) */}
      {tier >= 6 && (
        <g stroke="var(--sk-rail)" strokeWidth="1" opacity="0.35" fill="none">
          <path d="M 2 54 L 68 48 M 2 63 L 68 56 M 14 53 L 14 62 M 34 51.5 L 34 60 M 54 50 L 54 58" />
          <path d="M 318 54 L 252 48 M 318 63 L 252 56 M 306 53 L 306 62 M 286 51.5 L 286 60 M 266 50 L 266 58" />
        </g>
      )}
      {tier >= 6 && (
        <g opacity="0.9">
          <g className="sk-hall-spark">
            <path d="M 36 24 L 48 24 M 42 18 L 42 30" stroke="var(--sk-brass)" strokeWidth="0.8" opacity="0.7" fill="none" />
            <circle cx="42" cy="24" r="1.4" fill="var(--sk-spot)" />
          </g>
        </g>
      )}

      {/* after hours: the lamp — crossing follow-spot (tier ≥ 8), skirt, core */}
      <g className="sk-hall-cone">
        {tier >= 8 && <polygon points="22,-4 54,-4 226,198 168,198" fill="url(#hall-beam)" opacity={0.45 * beam} />}
        <polygon points="128,-4 192,-4 244,198 76,198" fill="url(#hall-beam)" opacity={0.75 * beam} />
        <g opacity={beam}>
          <polygon className="sk-hall-breathe" points="146,-4 174,-4 206,198 114,198" fill="url(#hall-beamcore)" />
        </g>
      </g>

      {/* the matinee: a tall window shaft — a second pane joins at tier ≥ 8 */}
      <g className="sk-hall-shaft">
        <polygon points="134,-4 196,-4 186,198 118,198" fill="url(#hall-beam)" opacity={0.8 * beam} />
        <polygon points="150,-4 178,-4 172,198 140,198" fill="url(#hall-beamcore)" opacity={0.5 * beam} />
        {tier >= 8 && <polygon points="212,-4 238,-4 216,198 192,198" fill="url(#hall-beam)" opacity={0.55 * beam} />}
      </g>

      {/* pool of light with a soft edge */}
      <ellipse cx="160" cy="196" rx={pool} ry={pool * 0.2} fill="url(#hall-pool)" opacity={beam} />

      {/* stage boards — the stage widens as the venues grow */}
      <g stroke="var(--sk-boards)" strokeWidth="1" opacity="0.55">
        <line x1="12" y1="205" x2="308" y2="205" />
        {tier >= 1 && <line x1="26" y1="219" x2="294" y2="219" />}
        {tier >= 3 && <line x1="42" y1="233" x2="278" y2="233" />}
      </g>

      {/* the violin in the polish (tier ≥ 3), then on the boards */}
      {tier >= 3 && (
        <g className="sk-hall-reflect">
          <use href="#hall-violin" transform="translate(0 249.5) scale(1 -0.32)" filter="url(#hall-soft)" />
        </g>
      )}
      <use href="#hall-violin" />

      {/* a music stand joins at the pool's edge (tier ≥ 4) */}
      {tier >= 4 && (
        <g opacity="0.6">
          <path
            d="M 223 158 L 223 184 M 223 184 L 213 196 M 223 184 L 233 196 M 223 184 L 223 197"
            stroke="var(--sk-stand)"
            strokeWidth="1.6"
            strokeLinecap="round"
            fill="none"
          />
          <path d="M 210 158 L 236 152 L 234 141 L 208 147 Z" fill="var(--sk-stand)" />
        </g>
      )}

      {/* dust drifting in the light — one lattice, streak-fed */}
      <g opacity={0.35 + 0.65 * beam} fill="var(--sk-mote)">
        {dust.map((m, i) => (
          <circle key={i} className={`sk-hall-mote-${i % 3}`} cx={m.x} cy={m.y} r={m.r} opacity={m.o} />
        ))}
      </g>

      {/* the great stage: gold-edged curtains frame the scene (tier 9) */}
      {tier >= 9 && (
        <g>
          <path
            id="hall-curtain-l"
            d="M 0 -4 L 30 -4 C 22 30 35 66 27 102 C 19 140 33 174 23 212 L 0 212 Z"
            fill="url(#hall-curtain)"
          />
          <path
            d="M 30 -4 C 22 30 35 66 27 102 C 19 140 33 174 23 212"
            fill="none"
            stroke="var(--sk-brass)"
            strokeWidth="1.1"
            opacity="0.55"
          />
          <use href="#hall-curtain-l" transform="translate(320 0) scale(-1 1)" />
          <path
            d="M 290 -4 C 298 30 285 66 293 102 C 301 140 287 174 297 212"
            fill="none"
            stroke="var(--sk-brass)"
            strokeWidth="1.1"
            opacity="0.55"
          />
        </g>
      )}
    </svg>
  );
}
