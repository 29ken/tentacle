import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  STEP_PRESETS,
  usePracticeSet,
  type PracticeStep,
  type StepKind,
} from "../state/usePracticeSet.ts";
import { ChevronRightIcon, PlayIcon, TargetIcon, TuneIcon } from "../ui/icons.tsx";

const STEP_ICON: Record<StepKind, ReactNode> = {
  warmup: <TuneIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};
const STEP_HUE: Record<StepKind, string> = { warmup: "green", scales: "pink", piece: "blue" };

function stepSub(step: PracticeStep): string {
  if (step.kind === "warmup") return "Clean, even tone on open strings";
  if (step.kind === "scales") return "Graded scales & arpeggios";
  return step.pieceXml ? (step.pieceTitle ?? "Your piece") : "Add your MusicXML in Edit";
}

/**
 * The full-screen daily practice set: a boxed list of activities (lines between
 * them, not separate cards). Tap a row to start/record that activity; Edit mode
 * lets you finger-drag to reorder, rename, add/remove, and attach your own piece.
 */
export function PracticeSetView({ onStartStep }: { onStartStep: (step: PracticeStep) => void }) {
  const steps = usePracticeSet((s) => s.steps);
  const [editing, setEditing] = useState(false);

  return (
    <div className="panel practice-set-screen">
      <div className="row">
        <strong>Your routine</strong>
        <button className="text-btn" onClick={() => setEditing((e) => !e)}>
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      {editing ? <EditList steps={steps} /> : <StartList steps={steps} onStartStep={onStartStep} />}

      {editing && <EditControls />}
    </div>
  );
}

/** Read/run mode: a bordered box of divided rows, each starts its activity. */
function StartList({
  steps,
  onStartStep,
}: {
  steps: PracticeStep[];
  onStartStep: (step: PracticeStep) => void;
}) {
  return (
    <ol className="practice-list">
      {steps.map((step, i) => {
        const needsPiece = step.kind === "piece" && !step.pieceXml;
        return (
          <li key={step.id}>
            <button
              className="practice-row"
              onClick={() => onStartStep(step)}
              disabled={needsPiece}
            >
              <span className="practice-row-no mono">{i + 1}</span>
              <span className={`practice-row-icon hue-${STEP_HUE[step.kind]}`} aria-hidden="true">
                {STEP_ICON[step.kind]}
              </span>
              <span className="practice-row-text">
                <span className="practice-row-title">{step.label}</span>
                <span className="practice-row-sub">{stepSub(step)}</span>
              </span>
              {!needsPiece && (
                <span className="practice-row-go" aria-hidden="true">
                  <ChevronRightIcon />
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Edit mode: finger-drag to reorder, rename, attach a piece, remove.
 *
 * The dragged row LIFTS and follows the finger (translateY tracking the pointer),
 * while the rows it passes slide out of the way; the actual array reorder is
 * committed only on release, so there's no mid-drag "warp". */
interface DragState {
  id: string;
  from: number; // original index of the dragged row
  y: number; // pixels dragged from the start point
  target: number; // index it would drop at
}

function EditList({ steps }: { steps: PracticeStep[] }) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const startYRef = useRef(0);
  const rowHRef = useRef(64); // measured row pitch at drag start

  const onGripDown = (e: ReactPointerEvent, id: string, from: number) => {
    const li = (e.currentTarget as HTMLElement).closest("li");
    rowHRef.current = li?.offsetHeight || 64;
    startYRef.current = e.clientY;
    (e.target as Element).setPointerCapture(e.pointerId);
    setDrag({ id, from, y: 0, target: from });
  };
  const onGripMove = (e: ReactPointerEvent) => {
    setDrag((d) => {
      if (!d) return d;
      const y = e.clientY - startYRef.current;
      const target = Math.max(0, Math.min(steps.length - 1, d.from + Math.round(y / rowHRef.current)));
      return { ...d, y, target };
    });
  };
  const onGripUp = () => {
    setDrag((d) => {
      if (d && d.target !== d.from) {
        const cur = [...usePracticeSet.getState().steps];
        const [moved] = cur.splice(d.from, 1);
        cur.splice(d.target, 0, moved);
        usePracticeSet.getState().setSteps(cur);
      }
      return null;
    });
  };

  // Where row `i` should sit visually mid-drag: the dragged row floats with the
  // finger; rows between its start and target slide one slot to open the gap.
  const offsetFor = (i: number): number => {
    if (!drag) return 0;
    if (i === drag.from) return drag.y;
    const h = rowHRef.current;
    if (drag.from < drag.target && i > drag.from && i <= drag.target) return -h;
    if (drag.from > drag.target && i < drag.from && i >= drag.target) return h;
    return 0;
  };

  return (
    <ol className="practice-list editing">
      {steps.map((step, i) => {
        const isDragged = drag?.id === step.id;
        return (
          <li
            key={step.id}
            className={isDragged ? "dragging" : ""}
            style={{
              transform: `translateY(${offsetFor(i)}px)`,
              transition: isDragged ? "none" : "transform 160ms var(--emph)",
              zIndex: isDragged ? 2 : 1,
            }}
          >
            <span
              className="practice-grip"
              aria-label="Drag to reorder"
              onPointerDown={(e) => onGripDown(e, step.id, i)}
              onPointerMove={onGripMove}
              onPointerUp={onGripUp}
              onPointerCancel={onGripUp}
            >
              ⠿
            </span>
            <EditFields step={step} />
          </li>
        );
      })}
    </ol>
  );
}

function EditFields({ step }: { step: PracticeStep }) {
  const { renameStep, removeStep, setPiece } = usePracticeSet.getState();
  const stepsLen = usePracticeSet((s) => s.steps.length);
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (file: File) => {
    // Store the raw MusicXML text (uncompressed .musicxml/.xml); validated on play.
    const xml = await file.text();
    setPiece(step.id, xml, file.name.replace(/\.[^.]+$/, ""));
  };

  return (
    <>
      <input
        type="text"
        className="practice-step-name"
        value={step.label}
        onChange={(e) => renameStep(step.id, e.target.value)}
        aria-label="Step name"
      />
      {step.kind === "piece" && (
        <>
          <input
            ref={fileRef}
            type="file"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onFile(f);
              e.target.value = "";
            }}
          />
          <button className="zoom-btn" onClick={() => fileRef.current?.click()} title="Add / replace MusicXML">
            {step.pieceXml ? "♪✓" : "♪+"}
          </button>
        </>
      )}
      <button
        className="zoom-btn"
        disabled={stepsLen <= 1}
        onClick={() => removeStep(step.id)}
        aria-label="Remove step"
      >
        ×
      </button>
    </>
  );
}

function EditControls() {
  const { addStep, resetToDefault } = usePracticeSet.getState();
  return (
    <div className="practice-add">
      <span className="hint">Add a step:</span>
      {STEP_PRESETS.map((p) => (
        <button key={p.kind} className="tonal" onClick={() => addStep(p.kind)}>
          + {p.label}
        </button>
      ))}
      <button className="text-btn" onClick={resetToDefault}>
        Reset to default
      </button>
    </div>
  );
}
