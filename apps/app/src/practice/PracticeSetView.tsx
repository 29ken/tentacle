import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  STEP_PRESETS,
  stepReady,
  stepTitle,
  usePracticeSet,
  type PracticeStep,
  type StepKind,
} from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import {
  BookIcon,
  CheckIcon,
  ChevronRightIcon,
  PlayIcon,
  TargetIcon,
  OpenStringsIcon,
  TunerIcon,
} from "../ui/icons.tsx";
import { MusicPicker, type MusicChoice } from "./MusicPicker.tsx";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { homeworkSubtitle, type Homework } from "./homework.ts";
import { useHomeworkStore } from "./useHomework.ts";
import { rungPosition, type Rung } from "./foundation.ts";
import { useFoundation } from "./useFoundation.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { todayMs } from "../state/studioTime.ts";
import {
  MAX_TARGET_MIN,
  TARGET_STEP_MIN,
  clampTarget,
  minutesLine,
  readDailyTarget,
  writeDailyTarget,
} from "./dailyTarget.ts";
import { useTf } from "../i18n.ts";
import { Segmented } from "../ui/Segmented.tsx";

const STEP_ICON: Record<StepKind, ReactNode> = {
  tuning: <TunerIcon />,
  warmup: <OpenStringsIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};
const STEP_HUE: Record<StepKind, string> = {
  tuning: "violet",
  warmup: "green",
  scales: "pink",
  piece: "blue",
};

/** A scan-backed piece step is READ, not played, so it doesn't wear the play
 *  triangle — the row's icon has to agree with what tapping it does. */
function stepIcon(step: PracticeStep): ReactNode {
  return step.kind === "piece" && step.piece?.kind === "pdf" ? <BookIcon /> : STEP_ICON[step.kind];
}

function stepSub(step: PracticeStep): string {
  if (step.kind === "tuning") return "Tune your strings to pitch";
  if (step.kind === "warmup") return "Clean, even tone on open strings";
  if (step.kind === "scales") return "Graded scales & arpeggios";
  if (!stepReady(step)) return "Tap to choose your music";
  // A scan has no notation behind it, so it opens in the reader rather than the
  // grader — say which, so the row doesn't promise a score it can't give.
  const activity = step.piece?.kind === "pdf" ? "Read in the sheet reader" : "Graded play-along";
  // When the title already shows the piece's name, describe the activity here
  // rather than repeating the name.
  return stepTitle(step) === step.pieceTitle ? activity : (step.pieceTitle ?? "Your piece");
}

/**
 * The full-screen daily practice set: a boxed list of activities (lines between
 * them, not separate cards). Tap a row to start/record that activity; each step
 * checks itself off automatically once you actually *start* its activity (mic
 * listening, live play begun, a scored take…) — there's no manual check, and
 * merely opening then leaving a step doesn't count. A piece step with no music
 * yet opens the chooser right from its row. Edit mode keeps the same rows and
 * puts the controls at the edges: remove on the left, drag handle on the
 * right, tap a name to rename it in place.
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

  const onPicked = (choice: MusicChoice) => {
    if (pickFor) {
      const set = usePracticeSet.getState();
      if (choice.via === "library") set.setPieceDoc(pickFor, choice.ref, choice.title);
      else set.setPiece(pickFor, choice.xml, choice.title);
    }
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

      {editing ? (
        <p className="practice-edit-hint">Drag the handle to reorder · tap a name to rename</p>
      ) : (
        <>
          <MinutesNote />
          <ProgressNote steps={steps} />
        </>
      )}

      {editing ? (
        <EditList steps={steps} onOpenPicker={setPickFor} />
      ) : (
        <StartList
          steps={steps}
          onStartStep={onStartStep}
          homework={onStartHomework ? homework : null}
          onStartHomework={onStartHomework}
          rung={rung}
          onChoosePiece={setPickFor}
        />
      )}

      {editing && <EditFooter />}

      {pickFor !== null && (
        <MusicPicker
          onPick={onPicked}
          onClose={() => setPickFor(null)}
          current={steps.find((s) => s.id === pickFor)?.piece?.docKey}
        />
      )}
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

/** Edit mode's knob for the goal the minutes line measures against: an
 *  iOS-alarm-style pair of wheels (hours · minutes) you flick with a thumb.
 *  Values snap under the center highlight; an out-of-range combination
 *  (0 h 0 min, or past the 2 h cap) glides back to the nearest valid goal. */
function TargetEditor() {
  const [target, setTarget] = useState(readDailyTarget);
  const commit = (totalMin: number) => {
    const next = clampTarget(totalMin);
    setTarget(next);
    writeDailyTarget(next);
  };
  const hrs = Math.floor(target / 60);
  const mins = target % 60;
  return (
    <div className="practice-target">
      <div className="practice-target-label">
        <span className="hint">Daily goal</span>
        <strong>{hrs > 0 ? (mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`) : `${mins} min`}</strong>
      </div>
      <div className="practice-goal-wheels">
        <div className="practice-wheel-highlight" aria-hidden="true" />
        <WheelColumn
          values={HOUR_VALUES}
          value={hrs}
          onChange={(h) => commit(h * 60 + mins)}
          label="Goal hours"
        />
        <span className="practice-wheel-unit" aria-hidden="true">
          hr
        </span>
        <WheelColumn
          values={MINUTE_VALUES}
          value={mins}
          onChange={(m) => commit(hrs * 60 + m)}
          label="Goal minutes"
        />
        <span className="practice-wheel-unit" aria-hidden="true">
          min
        </span>
      </div>
    </div>
  );
}

const HOUR_VALUES = Array.from({ length: Math.floor(MAX_TARGET_MIN / 60) + 1 }, (_, i) => i);
const MINUTE_VALUES = Array.from({ length: 60 / TARGET_STEP_MIN }, (_, i) => i * TARGET_STEP_MIN);

/** Row pitch of one wheel entry — must match .practice-wheel-item height. */
const WHEEL_ITEM_H = 34;

function nearestIdx(values: number[], v: number): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if (Math.abs(values[i] - v) < Math.abs(values[best] - v)) best = i;
  }
  return best;
}

/** One drum of the picker: a scroll-snap column, so the flick physics and the
 *  snap are the platform's own (that's what makes it feel like the Apple
 *  wheel). The value is committed once the scroll settles; taps jump too. */
function WheelColumn({
  values,
  value,
  onChange,
  label,
}: {
  values: number[];
  value: number;
  onChange: (v: number) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Highlighted row while the drum is still moving (live, per scroll event).
  const [liveIdx, setLiveIdx] = useState(() => nearestIdx(values, value));
  const settleTimer = useRef<number | undefined>(undefined);
  const mounted = useRef(false);

  // Keep the drum on the value — instantly on first layout, gliding when a
  // clamp corrects an out-of-range combination afterwards.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const idx = nearestIdx(values, value);
    const curIdx = Math.round(el.scrollTop / WHEEL_ITEM_H);
    if (idx !== curIdx) {
      el.scrollTo({ top: idx * WHEEL_ITEM_H, behavior: mounted.current ? "smooth" : "auto" });
      setLiveIdx(idx);
      // Roving tabindex just moved to this row; keep focus with it, but only when it
      // was already in the drum — a thumb flick must not pull focus off the page.
      if (el.contains(document.activeElement)) {
        el.querySelectorAll<HTMLElement>(".practice-wheel-item")[idx]?.focus();
      }
    }
    mounted.current = true;
  }, [value, values]);

  // A flick, then Done inside the settle window: EditFooter unmounts but the timer
  // still fires and commits — persisting whichever row the drum happened to be
  // nearest at the last scroll event rather than where it came to rest.
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const idx = Math.max(0, Math.min(values.length - 1, Math.round(el.scrollTop / WHEEL_ITEM_H)));
    setLiveIdx(idx);
    // No `scrollend` in older WebKit — treat a pause in scroll events as the
    // settle. Mid-momentum commits are harmless (the store just re-clamps).
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      if (values[idx] !== value) onChange(values[idx]);
    }, 140);
  };

  // The keyboard is the shared control's: arrows, Home/End and the roving
  // tabindex come from Segmented, so the drum answers a key the way every other
  // radiogroup in the app does (a paired keyboard or switch control is a
  // supported way onto a school iPad). Its arrows wrap where the old handler
  // clamped — the scroll effect above turns that into a glide from one end of
  // the drum to the other, which is the promise "radio button, 1 of 24" makes
  // everywhere else. Focus moves with the key press and the effect then keeps
  // it on the newly checked row, so a flick still never steals it.
  return (
    // The scroll container stays a plain div — the flick physics, the snap and
    // the settle timer are its — and the radiogroup sits inside it, because the
    // shared control owns the group's role and its items' aria and has no
    // scrolling of its own. A snap area may be any descendant of the scroll
    // container, so the rows still snap under the band. `practice-wheel-item`
    // on each option keeps the dressing, and `on` follows the live row rather
    // than the value so a moving drum highlights where it is, not where it was.
    <div className="practice-wheel" ref={ref} onScroll={onScroll}>
      <Segmented
        value={String(value)}
        onChange={(k) => onChange(Number(k))}
        options={values.map((v, i) => ({
          key: String(v),
          label: v,
          className: i === liveIdx ? "practice-wheel-item on" : "practice-wheel-item",
        }))}
        label={label}
        className="practice-wheel-track"
      />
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
  onChoosePiece,
}: {
  steps: PracticeStep[];
  onStartStep: (step: PracticeStep) => void;
  homework: Homework | null;
  onStartHomework?: (hw: Homework) => void;
  /** The foundation rung to show in place of "Scales & arpeggios", or null. */
  rung: Rung | null;
  /** Open the music chooser for an empty `piece` step, right from its row. */
  onChoosePiece: (stepId: string) => void;
}) {
  const done = useDailyProgress((s) => s.done);
  return (
    <ol className="practice-list">
      {steps.map((step, i) => {
        // An empty `piece` step falls back to the teacher's piece. The player's
        // OWN attached music always wins — homework only fills the gap.
        const usesHomework = step.kind === "piece" && !stepReady(step) && homework != null;
        // The scales row carries the foundation rung while the player is on the
        // ladder. Tapping it opens the same screen; only the exercise differs.
        const usesRung = step.kind === "scales" && rung != null;
        const needsPiece = step.kind === "piece" && !stepReady(step) && !usesHomework;
        const isDone = done.includes(step.id);
        return (
          <li key={step.id} className={isDone ? "done" : ""}>
            <button
              className="practice-row"
              // An empty piece row opens the music chooser directly — no detour
              // through Edit mode to make the row come alive.
              onClick={() =>
                needsPiece
                  ? onChoosePiece(step.id)
                  : usesHomework && homework
                    ? onStartHomework?.(homework)
                    : onStartStep(step)
              }
            >
              <span className="practice-row-no mono">{i + 1}</span>
              <span className={`practice-row-icon hue-${STEP_HUE[step.kind]}`} aria-hidden="true">
                {stepIcon(step)}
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
              <span className="practice-row-go" aria-hidden="true">
                <ChevronRightIcon />
              </span>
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

/** Edit mode: the rows keep their run-mode look (icon + name), and the controls
 * sit at the edges — a red − to remove on the left, a big drag handle on the
 * right. The name is plain text; tapping it swaps in an input to rename, so the
 * list never turns into a wall of form fields.
 *
 * Reorder: the dragged row LIFTS and follows the finger (translateY tracking the
 * pointer), while the rows it passes slide out of the way; the actual array
 * reorder is committed only on release, so there's no mid-drag "warp". */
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
  const tf = useTf();
  // The step whose name is being edited in place, or null (names are static
  // text otherwise — tapping one opens this).
  const [renaming, setRenaming] = useState<string | null>(null);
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
  /** Move one step to another slot — the single reorder, shared by the drag's
   *  release and the grip's arrow keys, so the two can never diverge. */
  const moveStep = (from: number, to: number) => {
    const cur = [...usePracticeSet.getState().steps];
    if (from === to || to < 0 || to >= cur.length) return;
    const [moved] = cur.splice(from, 1);
    cur.splice(to, 0, moved);
    usePracticeSet.getState().setSteps(cur);
  };

  const onGripUp = () => {
    setDrag((d) => {
      if (d) moveStep(d.from, d.target);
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

  const { renameStep, removeStep } = usePracticeSet.getState();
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
            <button
              className="practice-remove"
              disabled={steps.length <= 1}
              onClick={() => removeStep(step.id)}
              aria-label={tf("Remove {step}", { step: stepTitle(step) })}
            >
              −
            </button>
            <span className={`practice-row-icon hue-${STEP_HUE[step.kind]}`} aria-hidden="true">
              {stepIcon(step)}
            </span>
            <span className="practice-edit-text">
              {renaming === step.id ? (
                <RenameInput
                  initial={stepTitle(step)}
                  onCommit={(name) => {
                    if (name && name !== stepTitle(step)) renameStep(step.id, name);
                    setRenaming(null);
                  }}
                />
              ) : (
                <button
                  className="practice-edit-name"
                  onClick={() => setRenaming(step.id)}
                  title="Tap to rename"
                >
                  {stepTitle(step)}
                </button>
              )}
              {step.kind === "piece" && (
                // One clear entry point — the sheet handles both "from your
                // repertoire" and "upload a file".
                <button className="practice-music-link" onClick={() => onOpenPicker(step.id)}>
                  {stepReady(step) ? "Change music" : "Choose music"}
                </button>
              )}
            </span>
            <span
              className="practice-grip"
              // A bare span took the pointer and nothing else, so reordering the
              // routine was impossible without one — no role, no focus, no keys.
              role="button"
              tabIndex={0}
              aria-label={tf("Reorder {step}, {n} of {total}. Use the up and down arrows.", {
                step: stepTitle(step),
                n: i + 1,
                total: steps.length,
              })}
              onPointerDown={(e) => onGripDown(e, step.id, i)}
              onPointerMove={onGripMove}
              onPointerUp={onGripUp}
              onPointerCancel={onGripUp}
              onKeyDown={(e) => {
                const delta = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                if (delta === 0) return;
                e.preventDefault();
                moveStep(i, i + delta);
              }}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path
                  d="M4 8h16M4 16h16"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  fill="none"
                />
              </svg>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The in-place name editor a tapped step name turns into. Commits on Enter or
 *  blur; Escape cancels. Committing an empty string means "leave it alone". */
function RenameInput({ initial, onCommit }: { initial: string; onCommit: (name: string) => void }) {
  const [value, setValue] = useState(initial);
  // Guards the double-fire when Escape/Enter close the input and the removal
  // itself then blurs it.
  const doneRef = useRef(false);
  const commit = (name: string) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onCommit(name);
  };
  return (
    <input
      type="text"
      className="practice-rename-input"
      value={value}
      autoFocus
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => commit(value.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit(value.trim());
        if (e.key === "Escape") commit("");
      }}
      aria-label="Step name"
    />
  );
}

/** Short names for the add-chips — the full preset label still becomes the new
 *  step's name, this is just what fits on a chip. */
const STEP_SHORT: Record<StepKind, string> = {
  tuning: "Tuning",
  warmup: "Warm-up",
  scales: "Scales",
  piece: "Piece",
};

function EditFooter() {
  const { addStep, resetToDefault } = usePracticeSet.getState();
  const tf = useTf();
  return (
    <div className="practice-edit-footer">
      <div className="practice-add">
        <span className="hint">Add:</span>
        {STEP_PRESETS.map((p) => (
          // Every kind (piece included) adds a step you can fill in place — so a
          // removed "Your piece" can always be added back, then have music chosen.
          <button
            key={p.kind}
            className="practice-kind-chip"
            onClick={() => addStep(p.kind)}
            aria-label={tf("Add {name}", { name: p.label })}
          >
            <span className={`practice-kind-icon hue-${STEP_HUE[p.kind]}`} aria-hidden="true">
              {STEP_ICON[p.kind]}
            </span>
            {STEP_SHORT[p.kind]}
          </button>
        ))}
      </div>
      <TargetEditor />
      <button className="text-btn practice-reset" onClick={resetToDefault}>
        Reset to default
      </button>
    </div>
  );
}
