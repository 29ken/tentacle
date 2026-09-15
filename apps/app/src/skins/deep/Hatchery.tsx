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
import { lockBodyScroll } from "../../ui/bodyScrollLock.ts";
import { useModalDialog } from "../../ui/useFocusTrap.ts";
import { useBackButton } from "../../ui/hardwareBack.ts";
import type { BannerId } from "./banners.ts";
import { useInkyScaleVar } from "./deepState.ts";
import type { Draw } from "./gacha.ts";
import { MULTI, MULTI_COST } from "./glimmers.ts";
import { HatcheryDoor } from "./HatcheryDoor.tsx";
import { Run } from "./HatcheryRun.tsx";
import { drawRun } from "./useHatchery.ts";
import { useGlimmerBalance } from "./useGlimmerBalance.ts";

export function Hatchery({ onClose }: { onClose: () => void }) {
  const scaleVar = useInkyScaleVar();
  // A remembered banner is a nudge, so this is the entire new UI state and it
  // is deliberately not persisted.
  const [banner, setBanner] = useState<BannerId>("crest");
  const [run, setRun] = useState<Draw[] | null>(null);
  // a new run remounts the reveal, so "again" from the grid starts clean
  const [runId, setRunId] = useState(0);
  const purse = useGlimmerBalance();
  const again =
    purse >= MULTI_COST
      ? () => {
          const d = drawRun(banner, MULTI, true);
          if (d.length === 0) return;
          tapLight();
          setRun(d);
          setRunId((n) => n + 1);
        }
      : null;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);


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
  // Android Back is the same escape hatch: out of the run, then out of the door.
  // Without a claim the press was swallowed whole (ui/hardwareBack keeps the shell
  // off it under any aria-modal surface), and the ✕ was the only way out.
  useBackButton(run ? () => setRun(null) : onClose);

  // A drag anywhere on the reveal used to slide this sheet off its own edges and
  // show the den through, during the one moment the app most wants to be looked
  // at. The CSS contains the overscroll; this is the half that cannot be flicked
  // past (and it is counted, so the customize sheet beside it cannot strand it —
  // see ui/bodyScrollLock).
  useEffect(() => lockBodyScroll(), []);
  // Focus opens on the way out (never on a pull button), Tab keeps it here — the
  // den behind is still tabbable otherwise, and its focus ring is invisible under
  // a full-screen sheet — and the control that opened the door gets it back.
  useModalDialog(rootRef, closeRef);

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
        <Run key={runId} draws={run} onClose={() => setRun(null)} again={again} />
      ) : (
        <>
          <HatcheryDoor banner={banner} onBanner={setBanner} onRun={setRun} />
        </>
      )}
    </div>,
    document.body,
  );
}
