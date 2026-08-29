/**
 * The Hatchery — the portal shell, and nothing else.
 *
 * The door is a form (HatcheryDoor) and the reveal is a timeline
 * (HatcheryRun); this file owns only what both need: the dialog, the escape
 * hatch, focus, and Inky's edition.
 *
 * Portalled to <body> like the ceremony, for the same reason: .sk-home isolates
 * its stacking context and the fixed tab bar would paint over anything mounted
 * inside it.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tapLight } from "../../ui/haptics.ts";
import type { BannerId } from "./banners.ts";
import { useDeepState, useInkyScaleVar } from "./deepState.ts";
import type { Draw } from "./gacha.ts";
import { HatcheryDoor } from "./HatcheryDoor.tsx";
import { Run } from "./HatcheryRun.tsx";

export function Hatchery({ onClose }: { onClose: () => void }) {
  const scaleVar = useInkyScaleVar();
  const openHatchery = useDeepState((s) => s.openHatchery);
  // A remembered banner is a nudge, so this is the entire new UI state and it
  // is deliberately not persisted.
  const [banner, setBanner] = useState<BannerId>("crest");
  const [run, setRun] = useState<Draw[] | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  // Starting the star clock IS opening the door, in the same tick: stars are
  // earned from here forward, so until this runs the purse reads zero. It is
  // idempotent and ungated — see openHatchery for why it is not behind the
  // adoption gate that ensureAdopted uses.
  useEffect(() => {
    openHatchery();
  }, [openHatchery]);

  // Escape is caught on the way DOWN and stopped, so it never falls through to
  // the den underneath and closes it out from under a running reveal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      // during a run, escape leaves the run; on the door, it leaves
      if (run) setRun(null);
      else onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [run, onClose]);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  return createPortal(
    <div className="hx" role="dialog" aria-modal="true" aria-label="The Hatchery" ref={rootRef} style={scaleVar}>
      {/* Outside the door branch on purpose: a run must never be a trap. */}
      <button
        ref={closeRef}
        className="hx-back"
        onClick={() => {
          tapLight();
          if (run) setRun(null);
          else onClose();
        }}
        aria-label={run ? "Leave this run" : "Leave the Hatchery"}
      >
        ✕
      </button>

      {run ? (
        <Run draws={run} onClose={() => setRun(null)} />
      ) : (
        <>
          <header className="hx-head">
            <span className="sk-label">The Deep</span>
            <h1 className="hx-title">The Hatchery</h1>
          </header>
          <HatcheryDoor banner={banner} onBanner={setBanner} onRun={setRun} />
        </>
      )}
    </div>,
    document.body,
  );
}
