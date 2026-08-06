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
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  impactMedium,
  notifySuccess,
  selectionChanged,
  selectionEnd,
  selectionStart,
  tapLight,
} from "../../ui/haptics.ts";
import { InkyBody } from "./InkyHero.tsx";
import { CeremonyStage3D } from "./three/CeremonyStage3D.tsx";
import { Concretion, TreasureArt, TreasureDefs } from "./treasures.tsx";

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

function reducedMotion(): boolean {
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
    <div className="cer" role="dialog" aria-modal="true" aria-label="A retrieval">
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

        {/* Inky hauls in, drops the shell, settles to the side to watch */}
        {phase !== "risen" ? (
          <g className={phase === "approach" ? "cer-inky cer-inky-approach" : "cer-inky cer-inky-watch"}>
            <g transform="translate(236 196) scale(0.62)">
              <InkyBody />
            </g>
          </g>
        ) : (
          <g className="cer-inky cer-inky-bounce">
            <g transform="translate(236 196) scale(0.62)">
              <InkyBody />
            </g>
          </g>
        )}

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

/** The hatch — plays once, at the end of a brand-new player's first session. */
export function HatchVignette({ onDone }: { onDone: () => void }) {
  const [stage, setStage] = useState<"wobble" | "crack" | "out">("wobble");
  const [card, setCard] = useState(false);
  useContainedEsc(card, onDone);
  useEffect(() => {
    const calm = reducedMotion();
    const t1 = window.setTimeout(() => {
      impactMedium();
      setStage("crack");
    }, calm ? 400 : 2600);
    const t2 = window.setTimeout(() => {
      setStage("out");
    }, calm ? 800 : 3400);
    const t3 = window.setTimeout(() => {
      notifySuccess();
      setCard(true);
    }, calm ? 1400 : 4800);
    const w1 = window.setTimeout(() => tapLight(), 800);
    const w2 = window.setTimeout(() => tapLight(), 1700);
    return () => [t1, t2, t3, w1, w2].forEach(window.clearTimeout);
  }, []);
  const date = new Date().toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return createPortal(
    <div className="cer" role="dialog" aria-modal="true" aria-label="The hatch">
      <svg className="cer-scene" viewBox="0 0 320 300" aria-hidden="true">
        <ellipse cx="160" cy="216" rx="86" ry="16" fill="var(--sk-hero-glow)" opacity="0.1" />
        {stage !== "out" ? (
          <g transform="translate(160 188)">
            <g className={stage === "wobble" ? "cer-egg-wobble" : ""}>
              <ellipse rx="34" ry="43" fill="var(--sk-egg-shell)" stroke="var(--sk-egg-rim)" strokeWidth="2" />
              <ellipse cx="-10" cy="-16" rx="10" ry="15" fill="#ffffff" opacity="0.1" />
              {stage === "crack" && (
                <path d="M -12 -20 L -4 -10 L -10 0 L 0 10 L -4 20" stroke="#04070c" strokeWidth="2" fill="none" />
              )}
            </g>
          </g>
        ) : (
          <g transform="translate(160 196)">
            <g className="cer-inky-bounce">
              <g transform="scale(0.5)">
                <InkyBody />
              </g>
            </g>
          </g>
        )}
      </svg>
      {card && (
        <button className="cer-card" onClick={onDone}>
          <span className="cer-card-name">Hatched</span>
          <span className="cer-card-sub">Inklet · {date}</span>
          <span className="cer-card-hint">practice grows him</span>
        </button>
      )}
    </div>,
    document.body,
  );
}

/** The first encounter — an existing player meets Inky already grown. Quiet. */
export function EncounterVignette({ hours, onDone }: { hours: number; onDone: () => void }) {
  const [card, setCard] = useState(false);
  useContainedEsc(card, onDone);
  useEffect(() => {
    const t = window.setTimeout(() => {
      notifySuccess();
      setCard(true);
    }, reducedMotion() ? 600 : 2800);
    return () => window.clearTimeout(t);
  }, []);
  return createPortal(
    <div className="cer" role="dialog" aria-modal="true" aria-label="A first encounter">
      <svg className="cer-scene" viewBox="0 0 320 300" aria-hidden="true">
        <ellipse cx="160" cy="216" rx="86" ry="16" fill="var(--sk-hero-glow)" opacity="0.1" />
        <g className="cer-encounter" transform="translate(160 180)">
          <InkyBody />
        </g>
      </svg>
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
