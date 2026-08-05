/**
 * The Deep — hero: a pearl grown in the abyss.
 *
 * The pearl is practice made visible: its size follows the hours tier, its
 * nacre luster slowly turns (CSS), and the water carries one bioluminescent
 * mote per current-streak day. The scene itself is the reward ladder — kelp
 * roots at tier 2, a school of fish arrives at tier 4 (the kelp grows tall at
 * 5), an anglerfish lure sparks far right at tier 6, a whale passes far above
 * at tier 8, and at tier 9 the pearl earns an iridescent orbit ring. All
 * geometry is a pure function of props; every color reads a --sk-* token so
 * the same drawing lives in the sunlit shallows (light) and the midnight
 * abyss (dark).
 */
import type { HeroProps } from "../index.ts";

const rd = (v: number) => Math.round(v * 10) / 10;

/** Deterministic mote positions — golden-angle spiral, so adding a streak day
 *  adds a mote without reshuffling the others. The orbit follows the pearl's
 *  radius so motes ring the pearl at every tier instead of sinking into it. */
function motes(n: number, r: number): { x: number; y: number; s: number }[] {
  const out: { x: number; y: number; s: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = i * 2.399963; // golden angle (rad)
    const d = r + 16 + 10 * Math.sqrt(i + 1);
    out.push({
      x: rd(160 + Math.cos(a) * d),
      y: rd(126 + Math.sin(a) * d * 0.55),
      s: rd(1 + (i % 3) * 0.55),
    });
  }
  return out;
}

/** School of fish — a fixed arc upper-left, placed clear of the tier-9 pearl. */
const FISH: ReadonlyArray<{ x: number; y: number; s: number }> = [
  { x: 44, y: 58, s: 1 },
  { x: 58, y: 50, s: 0.85 },
  { x: 73, y: 44, s: 1.05 },
  { x: 89, y: 41, s: 0.8 },
  { x: 64, y: 63, s: 0.7 },
  { x: 80, y: 55, s: 0.95 },
  { x: 97, y: 49, s: 0.7 },
  { x: 52, y: 70, s: 0.6 },
];

/** Kelp fronds (stroked silhouettes rooted in the dune). Short pair appears at
 *  tier 2; the tall back pair joins at tier 5. All clear of the tier-9 pearl. */
const KELP_SHORT: ReadonlyArray<{ d: string; w: number; o: number }> = [
  { d: "M42 224 C48 206 38 192 46 176 C52 164 46 154 50 144", w: 4.5, o: 0.85 },
  { d: "M58 224 C62 212 54 202 60 190 C64 181 60 174 63 166", w: 3.5, o: 0.65 },
  { d: "M274 224 C268 208 278 194 270 178 C264 166 270 156 266 146", w: 4.5, o: 0.85 },
  { d: "M260 224 C258 214 264 204 259 194", w: 3, o: 0.6 },
];
const KELP_TALL: ReadonlyArray<{ d: string; w: number; o: number }> = [
  { d: "M30 224 C42 198 24 176 38 148 C46 130 34 114 44 96", w: 5, o: 0.45 },
  { d: "M288 224 C278 198 292 174 280 148 C272 130 284 112 276 96", w: 5, o: 0.45 },
];

export function DeepHero({ stats, tier }: HeroProps) {
  const r = 28 + tier * 6; // pearl radius by hours tier (28..82)
  const cy = 128;
  const glow = Math.min(1, 0.4 + stats.streak * 0.04);
  // Bioluminescent rim-light along the pearl's lower-left edge (arc 110°→165°).
  const rimArc = `M ${rd(160 - 0.342 * r)} ${rd(cy + 0.94 * r)} A ${r} ${r} 0 0 1 ${rd(
    160 - 0.966 * r,
  )} ${rd(cy + 0.259 * r)}`;
  return (
    <svg
      className="sk-hero-svg sk-hero-deep"
      viewBox="0 0 320 256"
      role="img"
      aria-label={`Your pearl — tier ${tier} of 9`}
    >
      <defs>
        <radialGradient id="deep-pearl" cx="38%" cy="32%" r="78%">
          <stop offset="0%" stopColor="var(--sk-hero-hi)" />
          <stop offset="48%" stopColor="var(--sk-hero-core)" />
          <stop offset="86%" stopColor="var(--sk-hero-lo)" />
          <stop offset="100%" stopColor="var(--sk-hero-lo)" stopOpacity="0.85" />
        </radialGradient>
        <linearGradient id="deep-iris" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--sk-iris-a)" />
          <stop offset="50%" stopColor="var(--sk-iris-b)" />
          <stop offset="100%" stopColor="var(--sk-iris-c)" />
        </linearGradient>
        <radialGradient id="deep-halo" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--sk-hero-glow)" stopOpacity="0.5" />
          <stop offset="55%" stopColor="var(--sk-hero-glow)" stopOpacity="0.16" />
          <stop offset="100%" stopColor="var(--sk-hero-glow)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="deep-rayg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-ray)" stopOpacity="0.8" />
          <stop offset="100%" stopColor="var(--sk-ray)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="deep-floorg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sk-floor-hi)" />
          <stop offset="100%" stopColor="var(--sk-floor)" />
        </linearGradient>
        <filter id="deep-soften" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="3" />
        </filter>
      </defs>

      {/* light shafts from the surface */}
      <g className="sk-deep-rays">
        <polygon className="sk-deep-ray" points="92,0 126,0 78,190 58,190" fill="url(#deep-rayg)" />
        <polygon className="sk-deep-ray" points="180,0 214,0 246,190 222,190" fill="url(#deep-rayg)" />
        <polygon className="sk-deep-ray" points="148,0 160,0 152,150 144,150" fill="url(#deep-rayg)" opacity="0.6" />
      </g>

      {/* tier 8 — a whale passes, far above */}
      {tier >= 8 && (
        <path
          className="sk-deep-whale"
          fill="var(--sk-deep-far)"
          d="M28 28 C46 16 82 12 104 20 C116 24 124 30 128 36 C112 42 90 44 70 42 C54 44 40 40 32 34 C28 40 20 45 12 46 C17 39 18 32 16 26 C22 24 27 25 28 28 Z"
        />
      )}

      {/* seafloor dune + the pearl's light pooling on it */}
      <path
        d="M0 224 C54 212 108 218 160 215 C214 212 266 208 320 218 L320 256 L0 256 Z"
        fill="url(#deep-floorg)"
        opacity="0.8"
      />
      <ellipse cx="160" cy="221" rx={rd(r * 1.15)} ry="6" fill="var(--sk-hero-glow)" opacity={rd(0.08 + glow * 0.12)} />

      {/* tier 2 — kelp roots; tier 5 — the back fronds grow tall */}
      {tier >= 2 && (
        <g className="sk-deep-kelp" fill="none" stroke="var(--sk-deep-kelp)" strokeLinecap="round">
          {tier >= 5 &&
            KELP_TALL.map((k, i) => <path key={`t${i}`} d={k.d} strokeWidth={k.w} opacity={k.o} />)}
          {KELP_SHORT.map((k, i) => <path key={i} d={k.d} strokeWidth={k.w} opacity={k.o} />)}
        </g>
      )}

      {/* tier 4 — a school arrives */}
      {tier >= 4 && (
        <g className="sk-deep-school">
          {FISH.map((f, i) => (
            <path
              key={i}
              d="M0 0 Q3.2 -2.4 6.4 0 Q3.2 1.8 0 0 Z"
              transform={`translate(${f.x} ${f.y}) scale(${f.s})`}
              fill="var(--sk-deep-fish)"
              opacity="0.55"
            />
          ))}
        </g>
      )}

      {/* tier 6 — an anglerfish lure hangs in from the dark, far right */}
      {tier >= 6 && (
        <g className="sk-deep-lure">
          <path d="M321 78 C305 84 298 92 300 104" fill="none" stroke="var(--sk-deep-far)" strokeWidth="1.3" opacity="0.6" />
          <circle cx="300" cy="107" r="6" fill="var(--sk-deep-lure)" opacity="0.18" />
          <circle className="sk-deep-lure-spark" cx="300" cy="107" r="2.1" fill="var(--sk-deep-lure)" />
        </g>
      )}

      {/* bioluminescent motes — one per current-streak day */}
      <g className="sk-deep-motes">
        {motes(Math.min(stats.streak, 28), r).map((m, i) => (
          <circle
            key={i}
            className={`sk-deep-mote sk-deep-mote-${i % 3}`}
            cx={m.x}
            cy={m.y}
            r={m.s}
            fill="var(--sk-mote)"
            opacity={0.3 + (i % 4) * 0.16}
          />
        ))}
      </g>

      {/* tier 1 — the water itself starts to answer: a soft caustic ring */}
      {tier >= 1 && (
        <circle
          className="sk-deep-caustic"
          cx="160"
          cy={cy}
          r={r + 16}
          fill="none"
          stroke="var(--sk-hero-glow)"
          strokeWidth="5"
          filter="url(#deep-soften)"
        />
      )}

      {/* the pearl (halo, nacre, luster, rim-light, speculars) */}
      <g className="sk-deep-pearl-g">
        {tier >= 9 && (
          <ellipse cx="160" cy={cy} rx="116" ry="30" transform={`rotate(-14 160 ${cy})`} fill="none" stroke="url(#deep-iris)" strokeWidth="1.4" opacity="0.35" />
        )}
        <circle cx="160" cy={cy} r={r * 2} fill="url(#deep-halo)" opacity={glow} />
        <circle cx="160" cy={cy} r={r} fill="url(#deep-pearl)" />
        <ellipse cx={rd(160 + 0.14 * r)} cy={rd(cy + 0.3 * r)} rx={rd(0.62 * r)} ry={rd(0.3 * r)} transform={`rotate(16 ${rd(160 + 0.14 * r)} ${rd(cy + 0.3 * r)})`} fill="url(#deep-iris)" opacity="0.1" />
        <ellipse className="sk-deep-sheen" cx="160" cy={rd(cy - 0.34 * r)} rx={rd(0.72 * r)} ry={rd(0.26 * r)} fill="url(#deep-iris)" />
        <circle cx="160" cy={cy} r={r} fill="none" stroke="url(#deep-iris)" strokeOpacity="0.5" strokeWidth="1.4" />
        <path d={rimArc} fill="none" stroke="var(--sk-hero-glow)" strokeWidth={rd(Math.max(1.6, r * 0.055))} strokeLinecap="round" opacity="0.4" />
        <circle cx={rd(160 - 0.34 * r)} cy={rd(cy - 0.42 * r)} r={rd(Math.max(2.2, r * 0.095))} fill="var(--sk-hero-hi)" opacity="0.95" />
        <circle cx={rd(160 - 0.1 * r)} cy={rd(cy - 0.56 * r)} r={rd(Math.max(1, r * 0.05))} fill="var(--sk-hero-hi)" opacity="0.7" />
        {tier >= 9 && (
          <path className="sk-deep-orbit" d="M47.5 156.1 A116 30 -14 0 0 272.5 99.9" fill="none" stroke="url(#deep-iris)" strokeWidth="1.6" strokeLinecap="round" />
        )}
      </g>
    </svg>
  );
}
