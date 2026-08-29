/**
 * The Hatchery's cinematic — one reveal, a run of them, and what a run came to.
 *
 * The tell is COLOUR, and it lands a beat BEFORE the egg opens. That ordering
 * is the whole trick: the player knows what is coming while it is still coming.
 * Everything else scales off that one signal — the descent, the ray count, the
 * pillar, the flash, the held silence, and how long the prize takes to rise.
 *
 * Two refusals live in here and must stay:
 *   · No near-miss. --hx-color commits ONCE, to the true tier, and never
 *     changes. There is no beat where the egg glows gold and settles to purple.
 *     Manufacturing a loss the player never had is the definitional dark
 *     pattern of gacha animation.
 *   · A ten tells you the good news UP FRONT. The run's best rarity floods the
 *     water before the first card, because the whole array is already resolved
 *     — the ledger is written before a single frame renders, so reordering the
 *     DISPLAY cannot touch odds or pity.
 *
 * Split out of Hatchery.tsx so the door and the cinematic stop sharing one
 * file: the door is a form, this is a timeline.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  impactMedium,
  notifySuccess,
  selectionChanged,
  selectionEnd,
  selectionStart,
  tapLight,
} from "../../ui/haptics.ts";
import { RARITIES, type Draw, type Rarity } from "./gacha.ts";
import egg from "./img/egg.webp";
import { InkyImage, looksFor } from "./InkyHero.tsx";
import { prizeFace, prizeOf } from "./prize.ts";
import { reducedMotion } from "./reducedMotion.ts";
import { useInkyLook } from "./useInkyLook.ts";

/**
 * One row per rarity, and nothing else in this file branches on it.
 *
 * The six beat lengths are handed to CSS as custom properties beside
 * --hx-color, so the timeline IS the durations and no rule hardcodes a number.
 * Time to card: common 1600 · rare 2420 · epic 4080 · legendary 5820 ms.
 */
export interface TierLook {
  label: string;
  color: string;
  rays: number;
  pillar: boolean;
  flash: boolean;
  /** Whether the payoff is Inky wearing it rather than the part sprite. */
  inky: boolean;
  descend: number;
  charge: number;
  commit: number;
  hold: number;
  open: number;
  rise: number;
}

export const LOOK: Record<Rarity, TierLook> = {
  common: {
    label: "Common", color: "#3fe0c8", rays: 0, pillar: false, flash: false, inky: false,
    descend: 0, charge: 800, commit: 420, hold: 0, open: 380, rise: 0,
  },
  rare: {
    label: "Rare", color: "#6aa8ff", rays: 6, pillar: false, flash: false, inky: false,
    descend: 0, charge: 1000, commit: 560, hold: 0, open: 440, rise: 420,
  },
  epic: {
    label: "Epic", color: "#8b7cf0", rays: 12, pillar: true, flash: false, inky: true,
    descend: 900, charge: 1100, commit: 700, hold: 0, open: 560, rise: 820,
  },
  legendary: {
    label: "Legendary", color: "#e2b256", rays: 20, pillar: true, flash: true, inky: true,
    descend: 1200, charge: 1200, commit: 700, hold: 900, open: 620, rise: 1200,
  },
};

const RANK: Record<Rarity, number> = { common: 0, rare: 1, epic: 2, legendary: 3 };

/** Mid-run reveals play at this fraction of their full timeline, and drop the
 *  descent and the held silence entirely. One scalar, so the tier table stays
 *  one row per rarity. */
const PACE_BRIEF = 0.6;
/** How long a mid-run card sits before it advances itself. */
const CARD_DWELL_BRIEF = 400;
/** Reduced motion: every beat still fires, only the timings collapse. */
const CALM_MS = { start: 0, end: 90, open: 150, card: 260 };

type Phase = "descend" | "charge" | "commit" | "hold" | "open" | "rise" | "card";

/** The beats of one reveal at a given pace, as (ms, phase) plus haptic hooks. */
function beatsOf(look: TierLook, pace: number, brief: boolean) {
  const D = brief ? 0 : Math.round(look.descend * pace);
  const C = Math.round(look.charge * pace);
  const M = Math.round(look.commit * pace);
  const H = brief ? 0 : Math.round(look.hold * pace);
  const O = Math.round(look.open * pace);
  const R = Math.round(look.rise * pace);
  return { D, C, M, H, O, R, total: D + C + M + H + O + R };
}

function Rays({ n, color }: { n: number; color: string }) {
  const rays = useMemo(
    () => Array.from({ length: n }, (_, i) => ({ a: (360 / n) * i + (i % 2) * 6, d: (i % 5) * 0.045 })),
    [n],
  );
  return (
    <div className="hx-rays" aria-hidden="true">
      {rays.map((r, i) => (
        <span
          key={i}
          className="hx-ray"
          // Bright at the centre and still bright past the egg's edge before it
          // goes. Running the gradient the other way puts all the light under
          // the shell, where none of it shows.
          style={{
            rotate: `${r.a}deg`,
            background: `linear-gradient(to top, ${color} 0%, ${color} 42%, transparent 100%)`,
            animationDelay: `${r.d}s`,
          }}
        />
      ))}
    </div>
  );
}

/** Nine dots of silt on the landing. Silt falls; it is never confetti. */
function Silt() {
  return (
    <div className="hx-silt" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} className="hx-silt-dot" style={{ left: `${12 + i * 9}%`, animationDelay: `${(i % 4) * 0.08}s` }} />
      ))}
    </div>
  );
}

export function Reveal({
  draw,
  brief,
  solo,
  onDone,
}: {
  draw: Draw;
  /** A mid-run reveal: quicker, no descent, no held silence, self-advancing. */
  brief: boolean;
  /** The whole run was this one draw, so the card carries the denouement a
   *  Summary would otherwise give it. Without this the rarest outcome — a
   *  single legendary — is also the shortest, dismissing straight to the door. */
  solo?: boolean;
  onDone: () => void;
}) {
  const calm = reducedMotion();
  const setPart = useInkyLook((s) => s.setPart);
  const setColorway = useInkyLook((s) => s.setColorway);
  const look = LOOK[draw.rarity];
  const pace = brief ? PACE_BRIEF : 1;
  const b = beatsOf(look, pace, brief);
  const [phase, setPhase] = useState<Phase>(calm ? "card" : b.D > 0 ? "descend" : "charge");
  const timers = useRef<number[]>([]);
  const scrubOpen = useRef(false);
  const face = useInkyLook((s) => s.face);
  const colorway = useInkyLook((s) => s.colorway);

  const clear = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  /** Run the reveal to its card. Two haptics, both correct — never a burst of
   *  the ones that were skipped. */
  const skip = () => {
    clear();
    if (scrubOpen.current) {
      selectionEnd();
      scrubOpen.current = false;
    }
    notifySuccess();
    setPhase("card");
  };

  useEffect(() => {
    const at = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));

    if (calm) {
      // Compress and keep, never delete: every outcome haptic still fires. The
      // rarity still reads, because it was never carried by movement — the
      // card's rim, its tier label and the thumb's glow all carry it.
      selectionStart();
      at(CALM_MS.end, () => selectionEnd());
      at(CALM_MS.open, () => impactMedium());
      at(CALM_MS.card, () => notifySuccess());
      return clear;
    }

    const startCharge = () => {
      selectionStart();
      scrubOpen.current = true;
      setPhase("charge");
    };
    if (b.D > 0) {
      at(b.D, () => {
        tapLight();
        startCharge();
      });
    } else {
      startCharge();
    }

    // three quickening ticks, landing on visible seam stages
    at(b.D + 0.25 * b.C, () => selectionChanged());
    at(b.D + 0.55 * b.C, () => selectionChanged());
    at(b.D + 0.85 * b.C, () => selectionChanged());

    const tCommit = b.D + b.C;
    at(tCommit, () => {
      setPhase("commit");
      selectionEnd(); // closes the scrub the charge opened
      scrubOpen.current = false;
    });
    at(tCommit + 120 * pace, () => (look.pillar || look.flash ? impactMedium() : selectionChanged()));

    const tHold = tCommit + b.M;
    if (b.H > 0) at(tHold, () => setPhase("hold")); // deliberately NO haptic

    const tOpen = tHold + b.H;
    at(tOpen, () => {
      setPhase("open");
      impactMedium();
    });

    const tRise = tOpen + b.O;
    if (b.R > 0) {
      at(tRise, () => setPhase("rise"));
      if (look.pillar || look.flash) at(tRise + 200 * pace, () => impactMedium());
    }

    at(b.total, () => {
      setPhase("card");
      notifySuccess();
    });
    return clear;
    // one staging per draw; the parent remounts with a fresh key per reveal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A mid-run card advances itself, so a ten does not need ten taps.
  useEffect(() => {
    if (phase !== "card" || !brief) return;
    const t = window.setTimeout(onDone, CARD_DWELL_BRIEF);
    return () => window.clearTimeout(t);
  }, [phase, brief, onDone]);

  const prize = prizeOf(draw.key);
  const lit = phase !== "descend" && phase !== "charge"; // the colour is out
  // forceBuilt, so an uncustomised Inky still renders through the part layers —
  // otherwise the flat colourway sprite would show him WITHOUT the prize on.
  const worn = look.inky ? prizeFace({ face, colorway, updatedAt: null }, draw.key) : null;
  const wornLook = worn ? looksFor(worn.face, worn.colorway, true) : null;

  const vars = {
    ["--hx-color"]: look.color,
    ["--hx-descend"]: `${b.D}ms`,
    ["--hx-charge"]: `${b.C}ms`,
    ["--hx-commit"]: `${b.M}ms`,
    ["--hx-hold"]: `${b.H}ms`,
    ["--hx-open"]: `${b.O}ms`,
    ["--hx-rise"]: `${b.R || 1}ms`,
  } as CSSProperties;

  return (
    <div
      className={`hx-reveal is-${phase} is-${draw.rarity}`}
      style={vars}
      role="button"
      tabIndex={0}
      aria-label={phase === "card" ? `${look.label}: ${prize.name}. Tap to continue.` : "Tap to skip"}
      onClick={phase === "card" ? onDone : skip}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        if (phase === "card") onDone();
        else skip();
      }}
    >
      {phase === "open" && look.flash && <div className="hx-flash" aria-hidden="true" />}
      {(phase === "open" || phase === "rise" || phase === "card") && look.rays > 0 && (
        <Rays n={look.rays} color={look.color} />
      )}
      {(phase === "open" || phase === "rise" || phase === "card") && look.pillar && (
        <div className="hx-pillar" aria-hidden="true" />
      )}

      {/* The egg is one photograph for every tier, so the rarity is painted ONTO
          it: .hx-tint is a sheet of the tier's colour masked by the egg's own
          alpha, which is what makes a legendary's shell go gold instead of
          leaving the tell to the halo alone. */}
      {phase !== "card" && (
        <div className="hx-egg-wrap" style={{ ["--hx-egg" as string]: `url(${egg})` }} aria-hidden="true">
          <div className="hx-halo" style={{ background: lit ? look.color : "#3fe0c8" }} />
          {/* Two clipped copies of the same shell, so it HINGES rather than
              exploding — the Deep opens things, it does not detonate them.
              Each half carries its OWN tint sheet inside it, so the colour
              travels with the shell: as a sibling overlay it stayed put while
              the halves swung away, leaving a hard rectangular seam. */}
          <div className="hx-half hx-egg-top">
            <img className="hx-egg" src={egg} alt="" />
            {lit && <div className="hx-tint" />}
          </div>
          <div className="hx-half hx-egg-bottom">
            <img className="hx-egg" src={egg} alt="" />
            {lit && <div className="hx-tint" />}
          </div>
          <div className="hx-seams" style={{ color: lit ? look.color : "#3fe0c8" }} />
          {(phase === "open" || phase === "rise") && <div className="hx-seam-spill" />}
          {phase === "charge" && b.D > 0 && <Silt />}
        </div>
      )}

      {phase === "rise" && (
        <div className="hx-prize" aria-hidden="true">
          {prize.thumb ? (
            <img src={prize.thumb} alt="" />
          ) : (
            <span className="hx-swatch" style={{ background: prize.swatch ?? look.color }} />
          )}
        </div>
      )}

      {phase === "card" && (
        <div className="hx-card" role="status">
          <span className="hx-tier">{look.label}</span>
          {/* For an epic or a legendary the payoff is HIM wearing it. A crown is
              a 257x184 cutout and a card showing it reads like a receipt; the
              character the child built, wearing the thing they just won, is
              this skin's answer to splash art and it needs no new asset. */}
          {wornLook ? (
            // NOT .cer-inky-img: that is absolutely positioned for the ceremony
            // stage, so on a card it escapes the flow and lands on top of the
            // name. This one is in-flow and carries its own bounce.
            <InkyImage className="hx-inky" src={wornLook.src} parts={wornLook.parts} />
          ) : prize.thumb ? (
            <img className="hx-thumb" src={prize.thumb} alt="" aria-hidden="true" />
          ) : (
            <span className="hx-thumb hx-swatch" style={{ background: prize.swatch ?? look.color }} />
          )}
          <span className="hx-name">{prize.name}</span>
          <span className="hx-slot">{prize.slot}</span>
          <span className="hx-new">New — ready to wear</span>
          {draw.guaranteed && <span className="hx-pity">Guaranteed</span>}
          {solo ? (
            <div className="hx-summary-actions">
              <button
                className="hx-done"
                onClick={(e) => {
                  e.stopPropagation(); // the card sits inside the skip surface
                  const w = prize.wear;
                  if (!w) return;
                  tapLight();
                  if (w.slot === "colorway") setColorway(w.id);
                  else setPart(w.slot, w.id);
                  onDone();
                }}
              >
                Wear it now
              </button>
              <button className="hx-done" onClick={onDone}>
                Done
              </button>
            </div>
          ) : (
            <span className="hx-tap">Tap to continue</span>
          )}
        </div>
      )}
      {phase !== "card" && <span className="hx-tap hx-tap-skip">Tap to skip</span>}
    </div>
  );
}

/** The water knows before you do: the run's best rarity floods the column while
 *  ten dim shells settle in. Telling the child the good news up front is the
 *  opposite of suspense-farming. */
function Aura({ best, n }: { best: Rarity; n: number }) {
  return (
    <div className="hx-aura" style={{ ["--hx-color" as string]: LOOK[best].color }} aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="hx-aura-cell" style={{ animationDelay: `${i * 40}ms` }} />
      ))}
    </div>
  );
}

const AURA_MS = 700;

export function Run({ draws, onClose }: { draws: Draw[]; onClose: () => void }) {
  const many = draws.length > 1;
  const calm = reducedMotion();
  const [i, setI] = useState(0);
  const [aura, setAura] = useState(many && !calm);

  // Best revealed LAST — a stable sort by rank, ties keeping draw order. Done
  // here and never in useHatchery: the ledger was written inside drawRun before
  // a frame rendered, so reordering the display cannot touch odds or pity.
  const order = useMemo(
    () => draws.map((d, n) => ({ d, n })).sort((a, z) => RANK[a.d.rarity] - RANK[z.d.rarity] || a.n - z.n).map((x) => x.d),
    [draws],
  );
  const best = useMemo(
    () => order.reduce<Rarity>((r, d) => (RANK[d.rarity] > RANK[r] ? d.rarity : r), RARITIES[0]),
    [order],
  );

  useEffect(() => {
    if (!aura) return;
    impactMedium();
    const t = window.setTimeout(() => setAura(false), AURA_MS);
    return () => window.clearTimeout(t);
  }, [aura]);

  if (aura) return <Aura best={best} n={order.length} />;
  if (i >= order.length) return <Summary draws={order} onClose={onClose} />;

  return (
    <>
      <Reveal
        key={i}
        draw={order[i]}
        brief={many && i < order.length - 1}
        solo={!many}
        // a single draw ends on its own card — it never falls through to a
        // Summary, which would be one prize in a grid built for ten
        onDone={() => (many ? setI(i + 1) : onClose())}
      />
      {/* Load-bearing, not a nicety: without it a run is a trap — the only way
          out would be tapping through every reveal. */}
      {many && (
        <button
          className="hx-skipall"
          onClick={() => {
            notifySuccess();
            setI(order.length);
          }}
        >
          Reveal all
        </button>
      )}
    </>
  );
}

export function Summary({ draws, onClose }: { draws: Draw[]; onClose: () => void }) {
  const setPart = useInkyLook((s) => s.setPart);
  const setColorway = useInkyLook((s) => s.setColorway);
  const wear = (key: string) => {
    const w = prizeOf(key).wear;
    if (!w) return;
    tapLight();
    if (w.slot === "colorway") setColorway(w.id);
    else setPart(w.slot, w.id);
  };
  // best first here — the run built to it, and the summary opens on the payoff
  const best = [...draws].sort((a, b) => RANK[b.rarity] - RANK[a.rarity]);
  return (
    <div className="hx-summary">
      <h2 className="hx-summary-title">What the water gave up</h2>
      <ul className="hx-grid">
        {best.map((d, n) => {
          const prize = prizeOf(d.key);
          return (
            <li key={n} className={`hx-cell is-${d.rarity}`} style={{ ["--hx-color" as string]: LOOK[d.rarity].color }}>
              <button onClick={() => wear(d.key)} aria-label={`Wear ${prize.name}`}>
                {prize.thumb ? (
                  <img src={prize.thumb} alt="" aria-hidden="true" />
                ) : (
                  <span className="hx-swatch" style={{ background: prize.swatch ?? LOOK[d.rarity].color }} />
                )}
                <span className="hx-cell-name">{prize.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="hx-summary-note">{draws.length} new</p>
      <div className="hx-summary-actions">
        <button className="hx-done" onClick={() => wear(best[0].key)}>
          Wear the best
        </button>
        <button className="hx-done" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}
