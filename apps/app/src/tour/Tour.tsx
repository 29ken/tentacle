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
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  markTourSeen,
  placeCard,
  spotlightBox,
  TOUR_STEPS,
  type Box,
} from "./tour.ts";

const SPOT_PAD = 8;

function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === null || b === null) return a === b;
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

function findTarget(name: string | null): Element | null {
  return name ? document.querySelector(`[data-tour="${name}"]`) : null;
}

export function Tour({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [spot, setSpot] = useState<Box | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const s = TOUR_STEPS[step];
  const last = step === TOUR_STEPS.length - 1;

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
          style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height }}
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
          {step + 1} / {TOUR_STEPS.length}
        </span>
        <h2 className="tour-title">{s.title}</h2>
        <p className="tour-body">{s.body}</p>
        {/* Dots on their own row: Skip + dots + Back + Next in one line overflows
            the card on a phone, poking Next past the card's edge. */}
        <span className="tour-dots" aria-hidden="true">
          {TOUR_STEPS.map((t, i) => (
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
