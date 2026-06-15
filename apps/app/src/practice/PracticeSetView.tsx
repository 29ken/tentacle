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

/** Edit mode: finger-drag to reorder, rename, attach a piece, remove. */
function EditList({ steps }: { steps: PracticeStep[] }) {
  const listRef = useRef<HTMLOListElement>(null);
  const dragIdRef = useRef<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  // The list under the pointer's Y → the index to drop at (first row whose middle
  // is below the pointer). Reorders the store live as the finger crosses rows.
  const reorderTo = (clientY: number) => {
    const id = dragIdRef.current;
    const list = listRef.current;
    if (!id || !list) return;
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-row]"));
    let to = rows.length - 1;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) {
        to = i;
        break;
      }
    }
    const cur = usePracticeSet.getState().steps;
    const from = cur.findIndex((s) => s.id === id);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...cur];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    usePracticeSet.getState().setSteps(next);
  };

  const onGripDown = (e: ReactPointerEvent, id: string) => {
    dragIdRef.current = id;
    setDragId(id);
    (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onGripMove = (e: ReactPointerEvent) => {
    if (dragIdRef.current) reorderTo(e.clientY);
  };
  const onGripUp = () => {
    dragIdRef.current = null;
    setDragId(null);
  };

  return (
    <ol className="practice-list editing" ref={listRef}>
      {steps.map((step) => (
        <li key={step.id} data-row className={dragId === step.id ? "dragging" : ""}>
          <span
            className="practice-grip"
            aria-label="Drag to reorder"
            onPointerDown={(e) => onGripDown(e, step.id)}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            onPointerCancel={onGripUp}
          >
            ⠿
          </span>
          <EditFields step={step} />
        </li>
      ))}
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
