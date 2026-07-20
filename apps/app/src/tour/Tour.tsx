/**
 * The guided-tour overlay (see tour.ts for the steps + pure logic).
 *
 * Rendering notes:
 * - Portaled to <body>: the home screen animates with transforms (entrance /
 *   page-turn), and a transformed ancestor would hijack position:fixed.
 * - The spotlight is one div whose huge box-shadow spread is the scrim, so the
 *   target stays at full brightness with everything else dimmed.
 * - The target is re-measured every animation frame while the tour is open:
 *   card entrance animations, the smooth scrollIntoView, and rotation all move
 *   it, and a rAF loop follows them all (one getBoundingClientRect per frame).
 * - Which steps to show is decided *after* mount, never during render — see
 *   `useResolvedSteps`. Reading the DOM in a render-phase `useState` initializer
 *   is what reduced the whole tour to its one anchor-less step.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  anchorsResolved,
  markTourSeen,
  placeCard,
  spotlightBox,
  spotRadius,
  TOUR_STEPS,
  visibleSteps,
  type Box,
  type TourStep,
} from "./tour.ts";

const SPOT_PAD = 8;
/** Give up waiting for anchors after this long and show whatever resolved. */
const ANCHOR_WAIT_MS = 1000;

function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === null || b === null) return a === b;
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

function findTarget(name: string | null): Element | null {
  return name ? document.querySelector(`[data-tour="${name}"]`) : null;
}

/**
 * The step list, resolved once the screen it describes is on screen.
 *
 * Deliberately an effect, not a `useState` initializer: initializers run in the
 * render phase, before React has committed anything to the DOM. Replaying the
 * tour from Settings dismisses the pushed view, returns to Home and opens the
 * tour in a single batched update, so during that render the document still
 * holds the *Settings* tree — no home header, no bottom nav, no `[data-tour]`
 * anchors at all. Every anchored step was therefore filtered out and the tour
 * rendered as a single "Welcome to Tentacle." card with nowhere to go.
 *
 * Anchors can also arrive a frame or two late (entrance transforms, a section
 * that renders once its data lands), so keep re-checking until at least one
 * lands rather than trusting the first look.
 *
 * Resolved exactly once and then frozen: the step count is printed in the
 * counter and the dots, and it must not renumber under the player mid-tour.
 */
function useResolvedSteps(): TourStep[] | null {
  const [steps, setSteps] = useState<TourStep[] | null>(null);
  useEffect(() => {
    let raf = 0;
    let started: number | null = null;
    const look = (now: number) => {
      if (started === null) started = now;
      const found = visibleSteps(TOUR_STEPS, (t) => findTarget(t) !== null);
      if (anchorsResolved(found) || now - started >= ANCHOR_WAIT_MS) {
        setSteps(found);
        return;
      }
      raf = requestAnimationFrame(look);
    };
    // The host screen has committed by the time effects run, so the common case
    // resolves on this first look; the rAF loop is only for late anchors.
    look(performance.now());
    return () => cancelAnimationFrame(raf);
  }, []);
  return steps;
}

export function Tour({ onClose }: { onClose: () => void }) {
  const steps = useResolvedSteps();
  // Nothing to show until the anchors are known — at most a frame in practice,
  // and the alternative is flashing a tour that is missing most of its steps.
  if (!steps) return null;
  return <TourOverlay steps={steps} onClose={onClose} />;
}

function TourOverlay({ steps, onClose }: { steps: TourStep[]; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [spot, setSpot] = useState<Box | null>(null);
  const [radius, setRadius] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // The welcome step is anchor-less so the list can never actually come back
  // empty; the fallback just keeps the hooks below total.
  const s = steps[step] ?? TOUR_STEPS[0];
  const last = step >= steps.length - 1;

  // Done and Skip both mark the tour seen — it stays replayable from Settings.
  const finish = () => {
    markTourSeen();
    onClose();
  };

  // Bring the step's target into view (the overlay blocks manual scrolling).
  useEffect(() => {
    const el = findTarget(s.target);
    if (!el) return;
    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  }, [s.target]);

  // Match the ring to the target's own corner radius, so the round header
  // buttons get a round ring and the hero keeps its big corners. Keyed on the
  // measured size rather than folded into the rAF loop below: an element's
  // radius only moves when it resizes, and getComputedStyle every frame would
  // force a style recalc 60x a second for a value that almost never changes.
  useEffect(() => {
    const el = findTarget(s.target);
    if (!el) {
      setRadius(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const r = spotRadius(getComputedStyle(el).borderTopLeftRadius, SPOT_PAD, {
      width: rect.width,
      height: rect.height,
    });
    setRadius((prev) => (prev === r ? prev : r));
  }, [s.target, spot?.width, spot?.height]);

  // Track the target + place the card, every frame while open.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = findTarget(s.target);
      const vp = { width: window.innerWidth, height: window.innerHeight };
      const next = el ? spotlightBox(el.getBoundingClientRect(), SPOT_PAD, vp) : null;
      setSpot((prev) => (sameBox(prev, next) ? prev : next));
      const card = cardRef.current;
      if (card) {
        const p = placeCard(next, { width: card.offsetWidth, height: card.offsetHeight }, vp);
        setPos((prev) => (prev && prev.top === p.top && prev.left === p.left ? prev : p));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [s.target]);

  // Escape = Skip.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div className="tour-layer" role="dialog" aria-modal="true" aria-label="App tour">
      {spot ? (
        <div
          className="tour-spot"
          style={{
            top: spot.top,
            left: spot.left,
            width: spot.width,
            height: spot.height,
            ...(radius ? { borderRadius: radius } : null),
          }}
        />
      ) : (
        <div className="tour-dim" />
      )}
      <div
        ref={cardRef}
        className="tour-card"
        // Hidden until the first measure pass has placed it (one frame).
        style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 16, visibility: "hidden" }}
      >
        <span className="tour-count mono">
          {step + 1} / {steps.length}
        </span>
        <h2 className="tour-title">{s.title}</h2>
        <p className="tour-body">{s.body}</p>
        {/* Dots on their own row: Skip + dots + Back + Next in one line overflows
            the card on a phone, poking Next past the card's edge. */}
        <span className="tour-dots" aria-hidden="true">
          {steps.map((t, i) => (
            <i key={t.id} className={i === step ? "on" : ""} />
          ))}
        </span>
        <div className="tour-nav">
          {!last && (
            <button className="text-btn tour-skip" onClick={finish}>
              Skip
            </button>
          )}
          {step > 0 && (
            <button className="tonal" onClick={() => setStep(step - 1)}>
              Back
            </button>
          )}
          <button className="primary" onClick={() => (last ? finish() : setStep(step + 1))}>
            {last ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
