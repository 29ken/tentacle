/**
 * The hoard — one chunky vinyl-styled treasure per milestone rung, in Inky's
 * material language (soft two-stop bodies, one specular, rationed glow).
 *
 * Hours = the Accretion line: things the ocean grows in layers.
 * Streak = the Light line: things that hold a flame.
 *
 * Treasures are art: literal hues on purpose (they must survive both the dark
 * den and the honorific card), with glow accents on the light line only.
 */
import type { ReactNode } from "react";

/* ---- shared bits ---- */

function Spec({ x = -6, y = -8, rx = 6, ry = 3 }: { x?: number; y?: number; rx?: number; ry?: number }) {
  return <ellipse cx={x} cy={y} rx={rx} ry={ry} fill="#ffffff" opacity="0.35" />;
}

const nacre = (
  <radialGradient id="tr-nacre" cx="38%" cy="30%" r="80%">
    <stop offset="0%" stopColor="#ffffff" />
    <stop offset="55%" stopColor="#f0e6ef" />
    <stop offset="100%" stopColor="#c3b2c9" />
  </radialGradient>
);

const dark = (
  <radialGradient id="tr-dark" cx="38%" cy="30%" r="80%">
    <stop offset="0%" stopColor="#6e7688" />
    <stop offset="55%" stopColor="#3a4152" />
    <stop offset="100%" stopColor="#1c2130" />
  </radialGradient>
);

const iris = (
  <linearGradient id="tr-iris" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stopColor="#3fe0c8" />
    <stop offset="45%" stopColor="#8b7cf0" />
    <stop offset="100%" stopColor="#ff9ac4" />
  </linearGradient>
);

const amber = (
  <linearGradient id="tr-amber" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stopColor="#f3c76a" />
    <stop offset="100%" stopColor="#a3641e" />
  </linearGradient>
);

/** Shared defs — rendered once by whoever draws treasures (Den, Ceremony). */
export function TreasureDefs() {
  return (
    <defs>
      {nacre}
      {dark}
      {iris}
      {amber}
    </defs>
  );
}

/* ---- the accretion line (hours) ---- */

const h1 = ( // keshi seed pearl — tiny, matte, humble
  <g>
    <circle r="7" fill="url(#tr-nacre)" />
    <Spec x={-2.4} y={-2.6} rx={2.4} ry={1.4} />
  </g>
);

const h5 = ( // baroque pearl — irregular, honest
  <g>
    <path d="M -9 -4 C -8 -12 4 -13 9 -7 C 13 -2 11 8 3 10 C -5 12 -12 6 -9 -4 Z" fill="url(#tr-nacre)" />
    <Spec x={-3} y={-5} rx={3.4} ry={1.8} />
  </g>
);

const h10 = ( // mabé blister — still fused to its shell half
  <g>
    <path d="M -14 6 A 14 12 0 1 1 14 6 Z" fill="#8a93a8" />
    <path d="M -14 6 A 14 12 0 1 1 14 6 Z" fill="none" stroke="#6a7288" strokeWidth="1.4" />
    <circle cy="-1" r="7.4" fill="url(#tr-nacre)" />
    <Spec x={-2.6} y={-3.6} rx={2.6} ry={1.5} />
  </g>
);

const h25 = ( // abalone shard — first true iridescence
  <g>
    <path d="M -12 -8 L 10 -12 L 13 4 L -2 12 L -13 3 Z" fill="url(#tr-iris)" opacity="0.9" />
    <path d="M -12 -8 L 10 -12 L 13 4 L -2 12 L -13 3 Z" fill="none" stroke="#e8f4f1" strokeWidth="1.2" opacity="0.6" />
    <path d="M -8 -4 q 9 -3 17 0 M -9 1 q 9 -2 18 1" stroke="#ffffff" strokeWidth="0.8" opacity="0.35" fill="none" />
  </g>
);

const h50 = ( // black-lip pearl — oil-slick sheen
  <g>
    <circle r="10" fill="url(#tr-dark)" />
    <path d="M -6 -6 a 8.5 8.5 0 0 1 11 -1" stroke="url(#tr-iris)" strokeWidth="2.2" strokeLinecap="round" fill="none" opacity="0.8" />
    <Spec x={-3.4} y={-4.4} rx={2.8} ry={1.6} />
  </g>
);

const h100 = ( // pearl cluster in an open oyster
  <g>
    <path d="M -16 6 A 16 13 0 1 1 16 6 Z" fill="#7c8699" transform="rotate(180)" />
    <path d="M -16 6 A 16 13 0 1 1 16 6 Z" fill="#9aa5b8" />
    <circle cx="-5" cy="1" r="5.4" fill="url(#tr-nacre)" />
    <circle cx="4" cy="-2" r="4.2" fill="url(#tr-nacre)" />
    <circle cx="6" cy="5" r="3.4" fill="url(#tr-nacre)" />
    <Spec x={-6.6} y={-1.4} rx={1.8} ry={1} />
  </g>
);

const h250 = ( // pearlized ammonite — deep time
  <g>
    <circle r="12" fill="url(#tr-nacre)" />
    <path
      d="M 0 0 m 10 0 a 10 10 0 1 1 -10 -10 a 7.5 7.5 0 1 1 -7.5 7.5 a 5 5 0 1 1 5 -5 a 2.6 2.6 0 1 1 -2.6 2.6"
      fill="none"
      stroke="#a08fae"
      strokeWidth="1.6"
    />
    <Spec x={-4} y={-6} rx={3} ry={1.6} />
  </g>
);

const h500 = ( // full-spectrum ammolite whorl
  <g>
    <circle r="12" fill="url(#tr-iris)" />
    <path
      d="M 0 0 m 10 0 a 10 10 0 1 1 -10 -10 a 7.5 7.5 0 1 1 -7.5 7.5 a 5 5 0 1 1 5 -5 a 2.6 2.6 0 1 1 -2.6 2.6"
      fill="none"
      stroke="#0d1626"
      strokeWidth="1.8"
      opacity="0.55"
    />
    <Spec x={-4} y={-6} rx={3} ry={1.6} />
  </g>
);

const h1000 = ( // the Pearl of the Deep — lit from within
  <g>
    <circle r="16" fill="var(--sk-hero-glow, #3fe0c8)" opacity="0.22" />
    <circle r="11" fill="url(#tr-nacre)" />
    <circle r="11" fill="none" stroke="url(#tr-iris)" strokeWidth="1.6" opacity="0.8" />
    <circle r="4" fill="#ffffff" opacity="0.85" />
  </g>
);

/* ---- the light line (streak) ---- */

const s3 = ( // frosted sea-glass ember
  <g>
    <path d="M -8 -9 L 8 -7 L 10 8 L -4 10 L -10 2 Z" fill="#9fd8cf" opacity="0.75" />
    <circle cx="0" cy="0" r="2.6" fill="#ffdf9e" className="tr-ember" />
  </g>
);

const s7 = ( // barnacled fishing float
  <g>
    <circle r="10" fill="#3f7d84" opacity="0.85" />
    <circle r="10" fill="none" stroke="#2a555c" strokeWidth="1.4" />
    <path d="M -10 0 L 10 0 M 0 -10 L 0 10" stroke="#2a555c" strokeWidth="1.2" opacity="0.7" />
    <circle cx="6" cy="-7" r="2.4" fill="#c9c2ae" />
    <circle cx="-7" cy="6" r="1.8" fill="#c9c2ae" />
    <circle cx="0" cy="0" r="3" fill="#ffecbd" className="tr-ember" />
  </g>
);

const s14 = ( // vial of dinoflagellates — living light
  <g>
    <rect x="-5" y="-12" width="10" height="22" rx="4" fill="#cfe6ef" opacity="0.35" />
    <rect x="-5" y="-12" width="10" height="22" rx="4" fill="none" stroke="#cfe6ef" strokeWidth="1.2" opacity="0.7" />
    <rect x="-4" y="-14" width="8" height="4" rx="1.6" fill="#8a93a8" />
    <circle cx="-1" cy="2" r="1.4" fill="#7ef0da" className="tr-ember" />
    <circle cx="2" cy="6" r="1.1" fill="#7ef0da" className="tr-ember" style={{ animationDelay: "-2s" }} />
    <circle cx="0" cy="-3" r="1" fill="#7ef0da" className="tr-ember" style={{ animationDelay: "-4s" }} />
  </g>
);

const s30 = ( // siphonophore strand — a chain of lights
  <g>
    <path d="M -12 -10 C -4 -2 -8 4 0 8 C 6 11 10 8 13 12" fill="none" stroke="#bcd0f0" strokeWidth="1.4" opacity="0.6" />
    <circle cx="-12" cy="-10" r="2.4" fill="#7ef0da" className="tr-ember" />
    <circle cx="-6" cy="-4" r="2" fill="#8b7cf0" className="tr-ember" style={{ animationDelay: "-1.5s" }} />
    <circle cx="-4" cy="3" r="2.2" fill="#7ef0da" className="tr-ember" style={{ animationDelay: "-3s" }} />
    <circle cx="3" cy="8" r="2" fill="#ff9ac4" className="tr-ember" style={{ animationDelay: "-4.5s" }} />
    <circle cx="13" cy="12" r="2.4" fill="#7ef0da" className="tr-ember" style={{ animationDelay: "-6s" }} />
  </g>
);

const s60 = ( // ship's oil lamp, still burning
  <g>
    <path d="M -7 12 L 7 12 L 5 4 L -5 4 Z" fill="url(#tr-amber)" />
    <rect x="-4.6" y="-8" width="9.2" height="12" rx="4" fill="#f3e7c9" opacity="0.4" />
    <rect x="-4.6" y="-8" width="9.2" height="12" rx="4" fill="none" stroke="#c9b98e" strokeWidth="1.2" />
    <path d="M 0 -1 q -2.4 -4 0 -7 q 2.4 3 0 7 Z" fill="#ffd98f" className="tr-ember" />
    <path d="M -5 -10 L 5 -10" stroke="#c9b98e" strokeWidth="1.6" strokeLinecap="round" />
  </g>
);

const s100 = ( // Fresnel lens fragment — a drowned lighthouse's eye
  <g>
    <path d="M -10 -12 L 10 -12 L 7 12 L -7 12 Z" fill="#d8ecef" opacity="0.5" />
    <path d="M -8.8 -7 L 8.8 -7 M -8.2 -2 L 8.2 -2 M -7.8 3 L 7.8 3 M -7.3 8 L 7.3 8" stroke="#ffffff" strokeWidth="1.4" opacity="0.55" />
    <circle cx="0" cy="-2" r="2.6" fill="#ffecbd" className="tr-ember" />
  </g>
);

const s200 = ( // The Beacon — a standing column of light
  <g>
    <rect x="-3" y="-18" width="6" height="34" rx="3" fill="var(--sk-hero-glow, #3fe0c8)" opacity="0.35" className="tr-ember" />
    <rect x="-1.4" y="-18" width="2.8" height="34" rx="1.4" fill="#eafffb" opacity="0.9" />
    <path d="M -8 16 L 8 16 L 5 10 L -5 10 Z" fill="#2c3a4a" />
  </g>
);

/* ---- the honors (awards.ts) ---- */

const awCowrie = ( // first clean performance
  <g>
    <ellipse rx="11" ry="8" transform="rotate(-18)" fill="url(#tr-nacre)" />
    <path d="M -8 3 Q 0 6.5 8 -1" stroke="#b98da5" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    <path d="M -6.5 3.6 L -5 2.6 M -3 4.6 L -1.6 3.4 M 1 4.8 L 2.2 3.5 M 4.6 3.4 L 5.6 2.2" stroke="#8a6a80" strokeWidth="0.9" />
    <Spec x={-4} y={-4} rx={3} ry={1.6} />
  </g>
);

const awEngraved = ( // an engraved limpet — one per recital-ready piece
  <g>
    <path d="M -11 6 L 0 -10 L 11 6 Q 0 12 -11 6 Z" fill="url(#tr-nacre)" />
    <path d="M 0 -10 L 0 7 M -5.5 -2 L -5.5 8 M 5.5 -2 L 5.5 8" stroke="#a99bb5" strokeWidth="0.8" opacity="0.8" />
    <path d="M -6 2.5 L 6 2.5" stroke="#8a7a96" strokeWidth="1" strokeLinecap="round" />
    <Spec x={-3.4} y={-3} rx={2.4} ry={1.3} />
  </g>
);

const awShard = ( // amphora shard — 5 pieces recital-ready
  <g>
    <path d="M -9 -8 L 8 -11 L 11 2 L 1 10 L -10 4 Z" fill="url(#tr-amber)" />
    <path d="M -6 -4 Q 2 -6 8 -5 M -6 0 Q 2 -2 9 -1" stroke="#6a3d10" strokeWidth="0.9" fill="none" opacity="0.7" />
    <Spec x={-3} y={-5} rx={2.6} ry={1.4} />
  </g>
);

const awAmphora = ( // the intact amphora — 10
  <g>
    <path d="M -3.5 -12 L 3.5 -12 L 3 -9 Q 9 -6 8 2 Q 7 10 0 13 Q -7 10 -8 2 Q -9 -6 -3 -9 Z" fill="url(#tr-amber)" />
    <path d="M -3.5 -11 Q -8 -9 -7 -4 M 3.5 -11 Q 8 -9 7 -4" stroke="#6a3d10" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    <path d="M -5 0 Q 0 -2 5 0" stroke="#6a3d10" strokeWidth="0.9" fill="none" opacity="0.7" />
    <Spec x={-2.6} y={-4} rx={2.2} ry={3} />
  </g>
);

const awBell = ( // the ship's bell — 25
  <g>
    <path d="M -8 8 L 8 8 L 6.5 3 Q 6 -8 0 -10 Q -6 -8 -6.5 3 Z" fill="url(#tr-amber)" />
    <rect x="-2" y="-13" width="4" height="4" rx="1.4" fill="#8a5c1d" />
    <path d="M -8 8 L 8 8" stroke="#6a3d10" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="0" cy="10.5" r="2" fill="#8a5c1d" />
    <Spec x={-2.6} y={-4} rx={2} ry={3.4} />
  </g>
);

const awVertebra = ( // one whale-fall vertebra
  <g fill="#d8d4c8">
    <circle r="6" />
    <path d="M -3 -5 L -7 -11 L -2 -8 Z M 3 -5 L 7 -11 L 2 -8 Z M -6 2 L -11 5 L -6 6 Z M 6 2 L 11 5 L 6 6 Z" />
    <circle r="2.2" fill="#a9a598" />
  </g>
);

const awSkull = ( // the whale skull — the den's centerpiece
  <g fill="#d8d4c8">
    <path d="M -14 2 Q -12 -8 -2 -8 L 12 -5 Q 15 -4 14 0 L 12 3 Q 4 6 -4 5 Q -10 8 -14 6 Z" />
    <circle cx="6" cy="-1.6" r="1.8" fill="#6d6a60" />
    <path d="M -14 6 Q -8 9 -2 7" stroke="#a9a598" strokeWidth="1.2" fill="none" />
  </g>
);

const awPebble = ( // a shore-worn pebble — one perfect week
  <g>
    <path d="M -8 -3 C -6 -8 6 -8 8 -2 C 9 3 5 7 0 7 C -5 7 -9 2 -8 -3 Z" fill="#8fa6b8" />
    <path d="M -4 -1 Q 0 -3 4 -1" stroke="#e8eef4" strokeWidth="1" fill="none" opacity="0.7" />
    <Spec x={-2.6} y={-3} rx={2.4} ry={1.2} />
  </g>
);

const ART: Record<string, ReactNode> = {
  h1,
  h5,
  h10,
  h25,
  h50,
  h100,
  h250,
  h500,
  h1000,
  s3,
  s7,
  s14,
  s30,
  s60,
  s100,
  s200,
  "aw-cowrie": awCowrie,
  "aw-engraved": awEngraved,
  "aw-shard": awShard,
  "aw-amphora": awAmphora,
  "aw-bell": awBell,
  "aw-vertebra": awVertebra,
  "aw-skull": awSkull,
  "aw-pebble": awPebble,
};

/** One treasure, centered on (0,0) in a ~±18 unit box. Wrap in your own svg. */
export function TreasureArt({ id }: { id: string }) {
  return <g className="tr-art">{ART[id] ?? h1}</g>;
}

/* ---- the concretion (locked shells + the ceremony's rock) ---- */

/**
 * A barnacled concretion. `seam` (0..1) lengthens the glow seams as the rung
 * approaches; `cracks` (0..3) staggers open during the ceremony's pry.
 */
export function Concretion({ seam = 0, cracks = 0 }: { seam?: number; cracks?: number }) {
  return (
    <g className="tr-concretion">
      <path
        d="M -16 2 C -18 -8 -10 -15 0 -15 C 11 -15 18 -8 16 3 C 15 11 8 15 0 15 C -8 15 -15 10 -16 2 Z"
        fill="var(--sk-crust, #182234)"
        stroke="var(--sk-crust-rim, #223048)"
        strokeWidth="1.6"
      />
      {/* barnacles */}
      <circle cx="-7" cy="-8" r="2.6" fill="var(--sk-crust-rim, #223048)" />
      <circle cx="8" cy="-5" r="2" fill="var(--sk-crust-rim, #223048)" />
      <circle cx="3" cy="9" r="2.2" fill="var(--sk-crust-rim, #223048)" />
      {/* glow seams — anticipation rendered in the crust */}
      {seam > 0 && (
        <g stroke="var(--sk-hero-glow, #3fe0c8)" strokeWidth="1.2" fill="none" strokeLinecap="round">
          <path d="M -12 0 q 6 4 12 2" strokeDasharray="18" strokeDashoffset={18 - 18 * Math.min(1, seam)} opacity="0.9" />
          {seam > 0.5 && <path d="M 2 -10 q 4 6 10 7" strokeDasharray="14" strokeDashoffset={14 - 14 * Math.min(1, (seam - 0.5) * 2)} opacity="0.7" />}
        </g>
      )}
      {/* pry cracks */}
      {cracks >= 1 && <path d="M -10 -6 L -2 -1 L -6 6" stroke="#04070c" strokeWidth="1.6" fill="none" />}
      {cracks >= 2 && <path d="M 2 -12 L 5 -3 L 12 0" stroke="#04070c" strokeWidth="1.6" fill="none" />}
      {cracks >= 3 && <path d="M -4 14 L 0 4 L 9 8" stroke="#04070c" strokeWidth="1.8" fill="none" />}
    </g>
  );
}
