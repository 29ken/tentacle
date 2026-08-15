import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  STEP_PRESETS,
  stepTitle,
  usePracticeSet,
  type PracticeStep,
  type StepKind,
} from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import {
  CheckIcon,
  ChevronRightIcon,
  PlayIcon,
  TargetIcon,
  TuneIcon,
  TuningForkIcon,
} from "../ui/icons.tsx";
import { RepertoirePicker } from "./RepertoirePicker.tsx";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { homeworkSubtitle, type Homework } from "./homework.ts";
import { useHomeworkStore } from "./useHomework.ts";
import { rungPosition, type Rung } from "./foundation.ts";
import { useFoundation } from "./useFoundation.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { todayMs } from "../state/studioTime.ts";
import {
  MAX_TARGET_MIN,
  MIN_TARGET_MIN,
  TARGET_STEP_MIN,
  clampTarget,
  minutesLine,
  readDailyTarget,
  writeDailyTarget,
} from "./dailyTarget.ts";

const STEP_ICON: Record<StepKind, ReactNode> = {
  tuning: <TuningForkIcon />,
  warmup: <TuneIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};
const STEP_HUE: Record<StepKind, string> = {
  tuning: "violet",
  warmup: "green",
  scales: "pink",
  piece: "blue",
};

function stepSub(step: PracticeStep): string {
  if (step.kind === "tuning") return "Tune your strings to pitch";
  if (step.kind === "warmup") return "Clean, even tone on open strings";
  if (step.kind === "scales") return "Graded scales & arpeggios";
  if (!step.pieceXml) return "Choose your music in Edit";
  // When the title already shows the piece's name, describe the activity here
  // rather than repeating the name.
  return stepTitle(step) === step.pieceTitle ? "Graded play-along" : (step.pieceTitle ?? "Your piece");
}

/**
 * The full-screen daily practice set: a boxed list of activities (lines between
 * them, not separate cards). Tap a row to start/record that activity; each step
 * checks itself off automatically once you actually *start* its activity (mic
 * listening, live play begun, a scored take…) — there's no manual check, and
 * merely opening then leaving a step doesn't count. Edit mode lets you
 * finger-drag to reorder, rename, add/remove, and choose your own piece.
 */
export function PracticeSetView({
  onStartStep,
  onStartHomework,
}: {
  onStartStep: (step: PracticeStep) => void;
  /** Open the piece the player's teacher set. Absent = no homework routing. */
  onStartHomework?: (hw: Homework) => void;
}) {
  const steps = usePracticeSet((s) => s.steps);
  const [editing, setEditing] = useState(false);
  // The id of the piece step the repertoire/upload sheet is filling, or null.
  const [pickFor, setPickFor] = useState<string | null>(null);
  const refresh = useDailyProgress((s) => s.refresh);

  // The teacher's piece, which fills the `piece` step for a student who has no
  // music of their own — the step used to sit disabled reading "Choose your
  // music in Edit", which a beginner can't act on.
  const token = useCommunityAuth((s) => s.token);
  const homework = useHomeworkStore((s) => s.homework);
  const refreshHomework = useHomeworkStore((s) => s.refresh);
  useEffect(() => {
    void refreshHomework(token);
  }, [token, refreshHomework]);

  // A first-week player gets the foundation rung IN the scales row rather than a
  // second row or a mode switch — same list, same one tap, different content.
  // Null for everyone else, so nothing about this screen changes for them.
  const ladderActive = useFoundation((s) => s.active);
  const cleared = useFoundation((s) => s.cleared);
  const rung = useFoundation((s) => (ladderActive ? s.current() : null));
  void cleared; // re-run the selector as rungs are cleared

  // Drop any checks left from a previous day when the screen opens.
  useEffect(() => refresh(), [refresh]);

  const onPicked = (piece: { xml: string; title: string }) => {
    if (pickFor) usePracticeSet.getState().setPiece(pickFor, piece.xml, piece.title);
    setPickFor(null);
  };

  return (
    <div className="panel practice-set-screen">
      <div className="row">
        <strong>Your routine</strong>
        <button className="text-btn" onClick={() => setEditing((e) => !e)}>
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      {!editing && <MinutesNote />}
      {!editing && <ProgressNote steps={steps} />}

      {editing ? (
        <EditList steps={steps} onOpenPicker={setPickFor} />
      ) : (
        <StartList
          steps={steps}
          onStartStep={onStartStep}
          homework={onStartHomework ? homework : null}
          onStartHomework={onStartHomework}
          rung={rung}
        />
      )}

      {editing && <EditControls />}
      {editing && <TargetEditor />}

      {pickFor !== null && <RepertoirePicker onPick={onPicked} onClose={() => setPickFor(null)} />}
    </div>
  );
}

/** Measured practice against the day's goal: "12 of 20 minutes today" over a
 *  thin bar. The minutes are the studio clock's mic-verified time — what
 *  actually happened, not an estimate of what the steps might take — and the
 *  same number a teacher's roster shows. The goal is adjusted in Edit mode. */
function MinutesNote() {
  // Minute resolution on purpose: subscribing to `totals` itself would
  // re-render this screen every clock tick.
  const todayMin = useStudioSession((s) => Math.floor(todayMs(s.totals) / 60_000));
  // Re-read on each mount — the editor writes it, and leaving Edit remounts us.
  const [target] = useState(readDailyTarget);
  const met = todayMin >= target;
  return (
    <div className={met ? "practice-minutes goal-met" : "practice-minutes"}>
      <p>{minutesLine(todayMin, target)}</p>
      <div
        className="practice-minutes-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={target}
        aria-valuenow={Math.min(todayMin, target)}
        aria-label="Practice minutes today"
      >
        <span style={{ width: `${Math.min(100, (todayMin / target) * 100)}%` }} />
      </div>
    </div>
  );
}

/** Edit mode's one knob for the goal the minutes line measures against. */
function TargetEditor() {
  const [target, setTarget] = useState(readDailyTarget);
  const adjust = (delta: number) => {
    const next = clampTarget(target + delta);
    setTarget(next);
    writeDailyTarget(next);
  };
  return (
    <div className="practice-target">
      <span className="hint">Daily goal:</span>
      <button
        className="tonal"
        onClick={() => adjust(-TARGET_STEP_MIN)}
        disabled={target <= MIN_TARGET_MIN}
        aria-label="Lower the daily goal"
      >
        −
      </button>
      <strong>{target} min</strong>
      <button
        className="tonal"
        onClick={() => adjust(TARGET_STEP_MIN)}
        disabled={target >= MAX_TARGET_MIN}
        aria-label="Raise the daily goal"
      >
        +
      </button>
    </div>
  );
}

/** A line above the list: how much of today's set is left, or a "done" cheer. */
function ProgressNote({ steps }: { steps: PracticeStep[] }) {
  const done = useDailyProgress((s) => s.done);
  const total = steps.length;
  const completed = steps.filter((s) => done.includes(s.id)).length;
  if (total === 0) return null;
  if (completed >= total) {
    return <p className="practice-progress all-done">All done for today — nice work! 🎉</p>;
  }
  return (
    <p className="practice-progress">
      {completed === 0 ? "Not started yet" : `${completed} of ${total} done`} · finish today's set 💪
    </p>
  );
}

/** Read/run mode: a bordered box of divided rows; tap a row to start the
 *  activity. The trailing check is a read-only status — a step ticks itself off
 *  automatically once you actually start its activity, and can't be checked by
 *  hand (opening a row and backing out leaves it unchecked). */
function StartList({
  steps,
  onStartStep,
  homework,
  onStartHomework,
  rung,
}: {
  steps: PracticeStep[];
  onStartStep: (step: PracticeStep) => void;
  homework: Homework | null;
  onStartHomework?: (hw: Homework) => void;
  /** The foundation rung to show in place of "Scales & arpeggios", or null. */
  rung: Rung | null;
}) {
  const done = useDailyProgress((s) => s.done);
  return (
    <ol className="practice-list">
      {steps.map((step, i) => {
        // An empty `piece` step falls back to the teacher's piece. The player's
        // OWN attached music always wins — homework only fills the gap.
        const usesHomework = step.kind === "piece" && !step.pieceXml && homework != null;
        // The scales row carries the foundation rung while the player is on the
        // ladder. Tapping it opens the same screen; only the exercise differs.
        const usesRung = step.kind === "scales" && rung != null;
        const needsPiece = step.kind === "piece" && !step.pieceXml && !usesHomework;
        const isDone = done.includes(step.id);
        return (
          <li key={step.id} className={isDone ? "done" : ""}>
            <button
              className="practice-row"
              onClick={() =>
                usesHomework && homework ? onStartHomework?.(homework) : onStartStep(step)
              }
              disabled={needsPiece}
            >
              <span className="practice-row-no mono">{i + 1}</span>
              <span className={`practice-row-icon hue-${STEP_HUE[step.kind]}`} aria-hidden="true">
                {STEP_ICON[step.kind]}
              </span>
              <span className="practice-row-text">
                <span className="practice-row-title">
                  {usesHomework && homework
                    ? homework.piece.title
                    : usesRung && rung
                      ? rung.title
                      : stepTitle(step)}
                </span>
                <span className="practice-row-sub">
                  {usesHomework && homework
                    ? homeworkSubtitle(homework, new Date())
                    : usesRung && rung
                      ? `${rung.blurb} · step ${rungPosition(rung).index} of ${rungPosition(rung).total}`
                      : stepSub(step)}
                </span>
              </span>
              {!needsPiece && (
                <span className="practice-row-go" aria-hidden="true">
                  <ChevronRightIcon />
                </span>
              )}
            </button>
            {!needsPiece && (
              // Read-only status, not a button: a step is checked off only by
              // finishing its activity, never by tapping here.
              <span
                className={`practice-check${isDone ? " on" : ""}`}
                role="img"
                aria-label={isDone ? "Completed today" : "Not done yet"}
                title={isDone ? "Completed today" : "Finish this activity to check it off"}
              >
                <CheckIcon />
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Edit mode: finger-drag to reorder, rename, choose a piece, remove.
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

function EditList({
  steps,
  onOpenPicker,
}: {
  steps: PracticeStep[];
  onOpenPicker: (stepId: string) => void;
}) {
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
            <EditFields step={step} onOpenPicker={onOpenPicker} />
          </li>
        );
      })}
    </ol>
  );
}

function EditFields({
  step,
  onOpenPicker,
}: {
  step: PracticeStep;
  onOpenPicker: (stepId: string) => void;
}) {
  const { renameStep, removeStep } = usePracticeSet.getState();
  const stepsLen = usePracticeSet((s) => s.steps.length);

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
        // One clear entry point — the sheet handles both "from your repertoire"
        // and "upload a file", so there's nothing cryptic to decode.
        <button className="practice-piece-btn" onClick={() => onOpenPicker(step.id)}>
          {step.pieceXml ? "Change music" : "Choose music"}
        </button>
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
        // Every kind (piece included) adds a step you can fill in place — so a
        // removed "Your piece" can always be added back, then have music chosen.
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
