/**
 * The retrieval — The Deep's one extravagant ceremony (everything else stays
 * calm). Inky hauls a barnacled concretion into a pool of light; the player
 * pries it open with a sustained press; the treasure rises; the honorific is
 * conferred quietly. Haptics follow the shipped vocabulary beat for beat:
 *
 *   settle: tapLight → hold: selectionStart, selectionChanged ×3 (33/66/90%)
 *   → split: selectionEnd, then impactMedium (~100ms) → card: notifySuccess.
 *
 * Also carries the two one-time vignettes: the HATCH (a new player's first
 * session cracks the egg — non-interactive) and the FIRST ENCOUNTER (an
 * existing player meets Inky already grown; no fanfare, one journal line).
 *
 * Portalled to <body>: .sk-home isolates its stacking context and the fixed
 * tab bar would paint over anything mounted inside it (same lesson as
 * SkinCollection). Reduced motion: single crack + crossfade, no press ramp.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  impactMedium,
  notifySuccess,
  selectionChanged,
  selectionEnd,
  selectionStart,
  tapLight,
} from "../../ui/haptics.ts";
import { useHeroStats } from "../useHeroStats.ts";
import { useInkyGrowth } from "./deepState.ts";
import { InkyImage, useInkyLooks } from "./InkyHero.tsx";

import { CeremonyStage3D } from "./three/CeremonyStage3D.tsx";
import { Concretion, TreasureArt, TreasureDefs } from "./treasures.tsx";
import { treasureImg } from "./treasureImg.ts";

/**
 * His edition, handed to the ceremony's own root. Like the den, these overlays
 * are portalled outside the home tree, so they cannot inherit the growth
 * ladder — without this a two-hour Inky and a three-hundred-hour one arrive at
 * the ceremony exactly the same size.
 */
function useInkyScaleVar(): CSSProperties {
  // the size he has been SHOWN, not the one he has earned — a ceremony must
  // never be where a player first sees him bigger (see useInkyGrowth)
  return { ["--inky-scale" as string]: useInkyGrowth(useHeroStats()).scale } as CSSProperties;
}

/** One honor on the ceremony stage — a milestone rung or an award. */
export interface CeremonyItem {
  /** Ledger id (routes markCollected). */
  id: string;
  /** TreasureArt id. */
  artId: string;
  /** The honorific line (serif). */
  name: string;
  /** The measurement line under it. */
  subtitle: string;
}

/** Sustained-press length to open the crust (ms). */
const PRY_MS = 2400;
/** Crack thresholds — each fires one selectionChanged and one crack stage. */
const CRACKS = [0.33, 0.66, 0.9];

export function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

type Phase = "approach" | "ready" | "prying" | "risen";

/** Falling silt burst — a handful of dots, staggered; silt falls, never confetti. */
function Silt({ n, burst }: { n: number; burst: number }) {
  const dots = useMemo(
    () =>
      Array.from({ length: n }, (_, i) => ({
        x: 150 + ((i * 37 + burst * 13) % 60) - 30 + (i % 2) * 8,
        delay: (i % 6) * 0.07,
        r: 1 + (i % 3) * 0.6,
      })),
    [n, burst],
  );
  return (
    <g className="cer-silt" key={burst}>
      {dots.map((d, i) => (
        <circle key={i} className="cer-silt-dot" style={{ animationDelay: `${d.delay}s` }} cx={d.x} cy={150} r={d.r} />
      ))}
    </g>
  );
}

export function Ceremony({
  item,
  abbreviated,
  onDone,
}: {
  item: CeremonyItem;
  /** Later honors in the same visit skip the approach. */
  abbreviated: boolean;
  onDone: () => void;
}) {
  const look = useInkyLooks();
  const scaleVar = useInkyScaleVar();
  const calm = reducedMotion();
  const [phase, setPhase] = useState<Phase>(abbreviated || calm ? "ready" : "approach");
  const [progress, setProgress] = useState(0); // pry progress 0..1, kept across releases
  const [card, setCard] = useState(false);
  // Real light when WebGL is willing; the SVG scene otherwise.
  const [svgScene, setSvgScene] = useState(false);
  const raf = useRef<number>(0);
  const holdFrom = useRef<{ t: number; base: number } | null>(null);
  const cracked = useRef(0); // haptic beats already fired

  // Approach: Inky hauls the shell in, sets it down (tapLight), withdraws.
  useEffect(() => {
    if (phase !== "approach") return;
    const settle = window.setTimeout(() => tapLight(), 2400);
    const done = window.setTimeout(() => setPhase("ready"), 2900);
    return () => {
      window.clearTimeout(settle);
      window.clearTimeout(done);
    };
  }, [phase]);

  // The card confers ~1.4s after the treasure rises.
  useEffect(() => {
    if (phase !== "risen") return;
    const t = window.setTimeout(() => {
      notifySuccess();
      setCard(true);
    }, 1400);
    return () => window.clearTimeout(t);
  }, [phase]);

  const split = () => {
    selectionEnd();
    window.setTimeout(() => impactMedium(), 100);
    setProgress(1);
    setPhase("risen");
  };

  const startHold = () => {
    if (phase !== "ready" && phase !== "prying") return;
    if (calm) return split(); // reduced motion: one crack, no ramp
    selectionStart();
    setPhase("prying");
    holdFrom.current = { t: performance.now(), base: progress };
    const tick = () => {
      const h = holdFrom.current;
      if (!h) return;
      const p = Math.min(1, h.base + (performance.now() - h.t) / PRY_MS);
      setProgress(p);
      // fire each crack beat exactly once, even across release/resume
      while (cracked.current < CRACKS.length && p >= CRACKS[cracked.current]) {
        selectionChanged();
        cracked.current += 1;
      }
      if (p >= 1) return split();
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  const endHold = () => {
    // Early release: the crust holds — no penalty, progress kept.
    if (holdFrom.current) {
      holdFrom.current = null;
      cancelAnimationFrame(raf.current);
      if (phase === "prying" && progress < 1) setPhase("ready");
    }
  };

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  // Esc never leaks to the den underneath (which would close it mid-run).
  useContainedEsc(card, onDone);

  // Keyboard lands on the press surface so hold-to-open works without touch.
  const pressRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (phase === "ready") pressRef.current?.focus();
  }, [phase]);

  const cracks = CRACKS.filter((c) => progress >= c).length;
  const date = new Date().toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

  return createPortal(
    <div className="cer" role="dialog" aria-modal="true" aria-label="A retrieval" style={scaleVar}>
      {!svgScene && (
        <CeremonyStage3D
          phase={phase}
          progress={progress}
          cracks={cracks}
          artId={item.artId}
          onUnavailable={() => setSvgScene(true)}
        />
      )}
      {svgScene && (
      <svg className="cer-scene" viewBox="0 0 320 300" aria-hidden="true">
        <TreasureDefs />
        {/* the one pool of light */}
        <ellipse cx="160" cy="216" rx="86" ry="16" fill="var(--sk-hero-glow)" opacity="0.1" />

        {/* (Inky himself is the DOM sprite below — he rides over either scene) */}

        {/* the concretion (hidden once the treasure has risen); the animated
            class sits on an inner group so the CSS transform can't clobber
            the positioning attribute */}
        {phase !== "risen" && (
          <g transform="translate(160 200)">
            <g
              className={[
                "cer-shell",
                phase === "approach" ? "cer-shell-carried" : "",
                phase === "prying" ? "cer-shell-strain" : "",
              ].join(" ")}
            >
              <g transform="scale(2.2)">
                <Concretion seam={progress} cracks={cracks} />
              </g>
            </g>
          </g>
        )}

        {/* silt puffs per crack stage */}
        {cracks > 0 && phase !== "risen" && <Silt n={10 + cracks * 4} burst={cracks} />}

        {/* the treasure, risen into its bloom (the turning class sits on its
            own group so the rotation can't clobber the scale attribute) */}
        {phase === "risen" && (
          <g className="cer-risen" transform="translate(160 150)">
            <circle r="52" fill="var(--sk-hero-glow)" opacity="0.14" className="cer-bloom" />
            <g transform="scale(2.4)">
              <g className="cer-turn">
                <TreasureArt id={item.artId} />
              </g>
            </g>
          </g>
        )}
      </svg>
      )}

      {/* the treasure itself, photographed, rising into the bloom */}
      {phase === "risen" && treasureImg(item.artId) && (
        <img className="cer-treasure" src={treasureImg(item.artId)} alt="" aria-hidden="true" />
      )}

      {/* Inky, in the flesh — the same render as the home stage, riding over
          whichever scene is behind him: he hauls in, settles to watch, and
          gives his one bounce when the treasure rises. */}
      <InkyImage
        className={[
          "cer-inky-img",
          phase === "approach" ? "is-approach" : "",
          phase === "risen" ? "is-bounce" : "",
        ].join(" ")}
        src={look.src}
        parts={look.parts}
      />

      {/* the press surface (whole screen) + prompt + card */}
      {(phase === "ready" || phase === "prying") && (
        <button
          ref={pressRef}
          className="cer-press"
          aria-label="Hold to open"
          onPointerDown={startHold}
          onPointerUp={endHold}
          onPointerCancel={endHold}
          onPointerLeave={endHold}
          onKeyDown={(e) => {
            if ((e.key === " " || e.key === "Enter") && !e.repeat) {
              e.preventDefault(); // a held key pries, exactly like a held finger
              startHold();
            }
          }}
          onKeyUp={(e) => {
            if (e.key === " " || e.key === "Enter") endHold();
          }}
        >
          <span className={phase === "ready" && progress === 0 ? "cer-prompt" : "cer-prompt cer-prompt-quiet"}>
            hold to open
          </span>
        </button>
      )}

      {card && (
        <button className="cer-card" onClick={onDone}>
          <span className="cer-card-name">{item.name}</span>
          <span className="cer-card-sub">
            {item.subtitle}
            {" · "}
            {date}
          </span>
          <span className="cer-card-hint">tap to place it in the den</span>
        </button>
      )}
    </div>,
    document.body,
  );
}

/** Esc stays inside a vignette (capture) — it advances once the card is up,
 *  and never falls through to close the den underneath. */
function useContainedEsc(cardUp: boolean, onDone: () => void) {
  const cardRef = useRef(cardUp);
  cardRef.current = cardUp;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (cardRef.current) doneRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/**
 * The way out of a vignette — the whole screen, always. The honorific card is
 * the only control these scenes have, and a centred caption does not read as a
 * button: a player who doesn't try tapping it is stuck in a screen with no
 * visible exit (the den's Back sits *under* this overlay). So the surface is
 * live from the first frame — a tap runs the scene to its end, a second tap
 * (or a tap on the card) leaves.
 */
function VignetteSurface({ card, onSkip, onDone }: { card: boolean; onSkip: () => void; onDone: () => void }) {
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <button
      ref={ref}
      className="cer-press"
      aria-label={card ? "Continue" : "Skip"}
      onClick={() => (card ? onDone() : onSkip())}
    />
  );
}

/** The hatch — plays once, at the end of a brand-new player's first session. */
export function HatchVignette({ onDone }: { onDone: () => void }) {
  const look = useInkyLooks();
  const scaleVar = useInkyScaleVar();
  const [stage, setStage] = useState<"wobble" | "crack" | "out">("wobble");
  const [card, setCard] = useState(false);
  useContainedEsc(card, onDone);
  const timers = useRef<number[]>([]);
  const stopTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  const raise = useCallback(() => {
    notifySuccess();
    setCard(true);
  }, []);
  useEffect(() => {
    const calm = reducedMotion();
    const at = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));
    at(800, tapLight);
    at(1700, tapLight);
    at(calm ? 400 : 2600, () => {
      impactMedium();
      setStage("crack");
    });
    at(calm ? 800 : 3400, () => setStage("out"));
    at(calm ? 1400 : 4800, raise);
    return stopTimers;
  }, [raise]);
  const date = new Date().toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return createPortal(
    <div className="cer" role="dialog" aria-modal="true" aria-label="The hatch" style={scaleVar}>
      <div className="cer-vignette">
        {stage !== "out" ? (
          <span
            className={["cer-egg-shell", stage === "wobble" ? "is-wobble" : "is-cracking"].join(" ")}
            aria-hidden="true"
          />
        ) : (
          <InkyImage className="cer-inky-img is-hatched" src={look.src} parts={look.parts} />
        )}
      </div>
      <VignetteSurface
        card={card}
        onDone={onDone}
        onSkip={() => {
          stopTimers();
          setStage("out");
          raise();
        }}
      />
      {card && (
        <button className="cer-card" onClick={onDone}>
          <span className="cer-card-name">Hatched</span>
          <span className="cer-card-sub">Inklet · {date}</span>
          <span className="cer-card-sub">practice grows him</span>
          <span className="cer-card-hint">tap to see the den</span>
        </button>
      )}
    </div>,
    document.body,
  );
}

/** The first encounter — an existing player meets Inky already grown. Quiet. */
export function EncounterVignette({ hours, onDone }: { hours: number; onDone: () => void }) {
  const look = useInkyLooks();
  const scaleVar = useInkyScaleVar();
  const [card, setCard] = useState(false);
  useContainedEsc(card, onDone);
  const timer = useRef(0);
  const raise = useCallback(() => {
    notifySuccess();
    setCard(true);
  }, []);
  useEffect(() => {
    timer.current = window.setTimeout(raise, reducedMotion() ? 600 : 2800);
    return () => window.clearTimeout(timer.current);
  }, [raise]);
  return createPortal(
    <div className="cer" role="dialog" aria-modal="true" aria-label="A first encounter" style={scaleVar}>
      <div className="cer-vignette">
        <InkyImage className="cer-inky-img is-encounter" src={look.src} parts={look.parts} />
      </div>
      <VignetteSurface
        card={card}
        onDone={onDone}
        onSkip={() => {
          window.clearTimeout(timer.current);
          raise();
        }}
      />
      {card && (
        <button className="cer-card" onClick={onDone}>
          <span className="cer-card-name">He's been here a while</span>
          <span className="cer-card-sub">{Math.floor(hours)} hours at depth already</span>
          <span className="cer-card-hint">tap to see the den</span>
        </button>
      )}
    </div>,
    document.body,
  );
}
