/**
 * The Atelier — hero: the instrument hung in the lamplight, varnished by practice.
 *
 * The violin body hangs on its wire inside the lamp cone; the varnish FILL
 * rises with the hours tier (a clip from the lower bout up) and carries a slow
 * wet sheen. The streak feeds the lamp's warmth and the rosin dust in its beam.
 * Tier reveals: purfling ink (1), cut f-holes + brush pot (2), bench plane (3),
 * a finished violin on the far wall (4), clamp (5), a second wall instrument
 * (7), the golden-period edge light (9). Pure function of props — all idle
 * motion is CSS (skins/atelier.css), guarded for reduced motion.
 */
import type { HeroProps } from "../index.ts";

const BODY = `M 0 -52
  C 22 -52 32 -39 31 -24 C 30 -12 19 -7 19 0
  C 19 7 30 10 33 24 C 36 44 20 57 0 57
  C -20 57 -36 44 -33 24 C -30 10 -19 7 -19 0
  C -19 -7 -30 -12 -31 -24 C -32 -39 -22 -52 0 -52 Z`;

const FHOLE_L = "M -10 -10 c -2.6 7 -2.6 14 0 21";
const FHOLE_R = "M 10 -10 c 2.6 7 2.6 14 0 21";

/** Rosin dust inside the lamp cone — deterministic spiral (a few always, one
 *  more per streak day, capped) so a new day adds a mote without reshuffling. */
function dust(n: number): { x: number; y: number; r: number }[] {
  const out: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < n; i++) {
    const y = 36 + ((i * 53 + 17) % 156);
    const hw = 16 + (y - 8) * 0.32; // cone half-width at this height
    out.push({ x: 160 + Math.sin(i * 2.4) * hw * 0.8, y, r: 0.8 + (i % 3) * 0.4 });
  }
  return out;
}

/** A finished instrument hung on the far wall — earned work, out of the light. */
function WallViolin({ x, s, tilt = 0 }: { x: number; s: number; tilt?: number }) {
  return (
    <g opacity="0.55">
      <line x1={x} y1="0" x2={x} y2={96 - 96 * s} stroke="var(--sk-wall)" strokeWidth="1" />
      <g transform={`translate(${x} 96) rotate(${tilt}) scale(${s})`} fill="var(--sk-wall)">
        <circle cx="0" cy="-90" r="6.5" />
        <rect x="-3.4" y="-88" width="6.8" height="42" rx="2.4" />
        <path d={BODY} />
      </g>
    </g>
  );
}

export function AtelierHero({ stats, tier }: HeroProps) {
  const varnish = tier / 9; // how much of the body carries finish
  const lamp = Math.min(1, 0.4 + stats.streak * 0.035);
  const fillTop = 57 - varnish * 109; // clip rises lower bout → upper bout
  const motes = dust(Math.min(4 + stats.streak, 16));
  return (
    <svg
      className="sk-hero-svg sk-hero-atelier"
      viewBox="0 0 320 256"
      role="img"
      aria-label={`Your instrument — ${Math.round(varnish * 100)}% varnished, tier ${tier} of 9`}
    >
      <defs>
        <linearGradient id="atelier-blank" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-wood-raw-hi)" />
          <stop offset="100%" stopColor="var(--sk-wood-raw-lo)" />
        </linearGradient>
        <linearGradient id="atelier-varnish" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-varnish-hi)" />
          <stop offset="55%" stopColor="var(--sk-varnish-mid)" />
          <stop offset="100%" stopColor="var(--sk-varnish-lo)" />
        </linearGradient>
        <linearGradient id="atelier-sheen-g" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--sk-sheen)" stopOpacity="0" />
          <stop offset="50%" stopColor="var(--sk-sheen)" stopOpacity="0.5" />
          <stop offset="100%" stopColor="var(--sk-sheen)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="atelier-cone-g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-lamp)" stopOpacity="0.55" />
          <stop offset="100%" stopColor="var(--sk-lamp)" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="atelier-pool" cx="50%" cy="0%" r="90%">
          <stop offset="0%" stopColor="var(--sk-lamp)" stopOpacity="0.5" />
          <stop offset="100%" stopColor="var(--sk-lamp)" stopOpacity="0" />
        </radialGradient>
        <clipPath id="atelier-body">
          <path d={BODY} />
        </clipPath>
        <clipPath id="atelier-fill">
          <rect x="-40" y={fillTop} width="80" height={Math.max(0, 57 - fillTop)} />
        </clipPath>
        <filter id="atelier-soft" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="3" />
        </filter>
      </defs>

      {/* the far wall — finished work accumulates out of the lamplight */}
      {tier >= 4 && <WallViolin x={52} s={0.32} tilt={-4} />}
      {tier >= 7 && <WallViolin x={272} s={0.28} tilt={5} />}

      {/* the lamp (off-frame above): cone + pool; the streak feeds its warmth */}
      <polygon className="sk-atelier-cone" points="132,-2 188,-2 260,218 60,218" fill="url(#atelier-cone-g)" />
      <ellipse cx="160" cy="26" rx="142" ry="112" fill="url(#atelier-pool)" opacity={lamp} />

      {/* rosin dust drifting in the beam */}
      <g fill="var(--sk-dust)">
        {motes.map((m, i) => (
          <circle
            key={i}
            className={i % 2 ? "sk-atelier-mote-b" : "sk-atelier-mote-a"}
            style={{ animationDelay: `-${((i * 1.9) % 11).toFixed(1)}s` }}
            cx={m.x}
            cy={m.y}
            r={m.r}
          />
        ))}
      </g>

      {/* the hanging wire */}
      <line x1="160" y1="-2" x2="160" y2="60" stroke="var(--sk-tool)" strokeWidth="1.2" opacity="0.55" />
      <circle cx="160" cy="61.5" r="2.4" fill="none" stroke="var(--sk-tool)" strokeWidth="1.2" opacity="0.55" />

      <g transform="translate(160 116)">
        {/* raw blank — pale figured maple, flame stripes + center seam */}
        <path d={BODY} fill="url(#atelier-blank)" />
        <g clipPath="url(#atelier-body)" stroke="var(--sk-grain)" strokeWidth="1" opacity="0.32" fill="none">
          <path d="M -28 -22 q 4 8 0 18 q -4 10 0 20 q 4 10 0 16" />
          <path d="M -18 -35 q 4 9 0 20 q -4 11 0 22 q 4 11 0 20" />
          <path d="M -8 -44 q 4 10 0 22 q -4 12 0 24 q 4 12 0 22" />
          <path d="M 8 -44 q 4 10 0 22 q -4 12 0 24 q 4 12 0 22" />
          <path d="M 18 -35 q 4 9 0 20 q -4 11 0 22 q 4 11 0 20" />
          <path d="M 28 -22 q 4 8 0 18 q -4 10 0 16" />
        </g>
        <line x1="0" y1="-52" x2="0" y2="57" stroke="var(--sk-ink)" strokeWidth="0.6" opacity="0.12" />

        {/* the varnish — wet amber rising with the tier, sheen sweeping it */}
        {tier > 0 && (
          <g clipPath="url(#atelier-body)">
            <g clipPath="url(#atelier-fill)">
              <path d={BODY} fill="url(#atelier-varnish)" opacity="0.92" />
              <path d={BODY} fill="none" stroke="var(--sk-varnish-lo)" strokeWidth="5" opacity="0.45" />
              <g transform="skewX(-16)">
                <rect className="sk-atelier-sheen" x="-15" y="-70" width="30" height="145" fill="url(#atelier-sheen-g)" />
              </g>
            </g>
            {varnish < 1 && (
              <>
                <path
                  d={`M -37 ${fillTop} Q 0 ${fillTop + 2.6} 37 ${fillTop}`}
                  fill="none"
                  stroke="var(--sk-varnish-hi)"
                  strokeWidth="1.6"
                  opacity="0.85"
                />
                <path
                  className="sk-atelier-glisten"
                  d={`M -13 ${fillTop + 1} Q 1 ${fillTop + 2.2} 15 ${fillTop + 1}`}
                  fill="none"
                  stroke="var(--sk-sheen)"
                  strokeWidth="1.1"
                />
              </>
            )}
          </g>
        )}

        {/* purfling — inked once the first coat is earned; penciled before */}
        {tier >= 1 ? (
          <>
            <path d={BODY} fill="none" stroke="var(--sk-ink)" strokeWidth="1.2" opacity="0.75" />
            <path d={BODY} transform="scale(0.92)" fill="none" stroke="var(--sk-ink)" strokeWidth="0.7" opacity="0.5" />
          </>
        ) : (
          <path d={BODY} fill="none" stroke="var(--sk-grain)" strokeWidth="1" opacity="0.55" />
        )}

        {/* f-holes — pencil layout until tier 2 cuts them true */}
        {tier >= 2 ? (
          <g opacity="0.85">
            <g stroke="var(--sk-ink)" strokeWidth="1.8" fill="none" strokeLinecap="round">
              <path d={FHOLE_L} />
              <path d={FHOLE_R} />
            </g>
            <g fill="var(--sk-ink)">
              <circle cx="-11" cy="-11.5" r="1.7" />
              <circle cx="-9" cy="12.5" r="1.7" />
              <circle cx="11" cy="-11.5" r="1.7" />
              <circle cx="9" cy="12.5" r="1.7" />
            </g>
          </g>
        ) : (
          <g stroke="var(--sk-grain)" strokeWidth="1" fill="none" strokeLinecap="round" opacity="0.45">
            <path d={FHOLE_L} />
            <path d={FHOLE_R} />
          </g>
        )}

        {/* tier 9 — the golden period: the edge itself holds light */}
        {tier >= 9 && (
          <g>
            <path className="sk-atelier-gold" d={BODY} fill="none" stroke="var(--sk-gold)" strokeWidth="4" filter="url(#atelier-soft)" />
            <path d={BODY} fill="none" stroke="var(--sk-gold)" strokeWidth="1.4" opacity="0.9" />
          </g>
        )}
      </g>

      {/* the bench, with a shaving curl — work happened here */}
      <rect x="30" y="212" width="260" height="7" rx="3.5" fill="var(--sk-bench)" opacity="0.9" />
      <line x1="34" y1="212" x2="286" y2="212" stroke="var(--sk-wood-raw-hi)" strokeWidth="1" opacity="0.3" />
      <path d="M 122 210 q 3 -7 8 -4 q 4 2.4 0.6 5.4 q -2.6 1.8 -3.8 -0.8" fill="none" stroke="var(--sk-tool)" strokeWidth="1.3" opacity="0.55" />

      {/* tools take shape as the craft grows (hints before they're earned) */}
      {tier >= 3 ? (
        <g opacity="0.85">
          <rect x="62" y="203" width="34" height="8" rx="3" fill="var(--sk-tool)" />
          <circle cx="72" cy="199.5" r="3.4" fill="var(--sk-tool)" />
          <rect x="85" y="197" width="2.6" height="8" rx="1" fill="var(--sk-ink)" opacity="0.8" />
        </g>
      ) : (
        <line x1="66" y1="209" x2="92" y2="204" stroke="var(--sk-tool)" strokeWidth="2" strokeLinecap="round" opacity="0.45" />
      )}
      {tier >= 2 ? (
        <g opacity="0.85">
          <rect x="242" y="196" width="17" height="15" rx="3" fill="var(--sk-bench)" />
          <line x1="247" y1="197" x2="244" y2="183" stroke="var(--sk-tool)" strokeWidth="2" strokeLinecap="round" />
          <line x1="254" y1="197" x2="257" y2="181" stroke="var(--sk-tool)" strokeWidth="2" strokeLinecap="round" />
        </g>
      ) : (
        <line x1="228" y1="209" x2="256" y2="201" stroke="var(--sk-tool)" strokeWidth="2.2" strokeLinecap="round" opacity="0.5" />
      )}
      {tier >= 5 && (
        <g stroke="var(--sk-tool)" strokeWidth="2.4" fill="none" strokeLinecap="round" opacity="0.85">
          <path d="M 196 212 v -17 h 13" />
          <path d="M 209 195 v 9" />
          <line x1="203" y1="204" x2="209" y2="204" strokeWidth="2" />
        </g>
      )}
    </svg>
  );
}
