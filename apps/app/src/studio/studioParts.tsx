/**
 * The studio's shared parts — everything more than one layout needs.
 *
 * The room can be worn four ways (see useStudioLayout): the stacked lobby, a
 * single dial, a bento of tiles, or a live session log. They differ in *shape*,
 * not in truth: each one reads the same clock, the same focus score and the
 * same practice set. So the numbers are gathered once by StudioView, handed
 * down as StudioLayoutProps, and the widgets they're drawn with live here —
 * a layout picks the ones its shape calls for and arranges them its own way.
 */
import type { CSSProperties } from "react";
import { CheckIcon, PlayIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import { stepIcon, type Tool } from "./studioTools.tsx";
import { stepReady, stepTitle, type PracticeStep } from "../state/usePracticeSet.ts";
import type { StudioRoomState } from "../api/community.ts";
import type { StudioSession } from "../state/useStudioSession.ts";
import type { StudioVisibility } from "../state/studioTime.ts";
import type { DayBar, SessionFocus } from "./studioStats.ts";
import type { StudioSegment } from "../state/studioTime.ts";
import type { PieceGroup } from "../state/history.ts";
import type { ChainState } from "./studioChain.ts";
import type { Journey } from "./studioJourney.ts";
import type { CoachAction } from "./studioCoach.ts";

export const VIS_LABEL: Record<StudioVisibility, string> = {
  public: "Public studio",
  friends: "Friends only",
  private: "Private studio",
};

/**
 * Everything a studio layout is given. Gathered once in StudioView so the four
 * shapes can never disagree about what today looks like — a layout chooses what
 * to *show*, never what is true.
 */
export interface StudioLayoutProps {
  /** The open session (StudioView guards; a layout never sees a closed room). */
  session: StudioSession;

  /* --- the clock ------------------------------------------------------- */
  /** Practised today / this week / all time, in ms. */
  todayMs: number;
  weekMs: number;
  lifetimeMs: number;
  /** This week as columns, Monday → today. */
  weekBars: DayBar[];
  /** The clock is paused — quiet since the last note, but not a break yet. */
  holding: boolean;
  onBreak: boolean;

  /* --- this session ----------------------------------------------------- */
  /** Practice time accrued in this visit (breaks excluded). */
  sessionMs: number;
  /** Door to door, breaks included — what the journal is laid out against. */
  wallMs: number;
  /** This visit folded into contiguous stretches (buildStudioTimeline). */
  segments: StudioSegment[];
  focus: SessionFocus;

  /* --- the set ---------------------------------------------------------- */
  steps: PracticeStep[];
  /** Ids of the steps already ticked off today. */
  done: string[];
  /** The first unticked step — where you're standing. Undefined once done. */
  next: PracticeStep | undefined;
  streak: number;
  /** Today already counts towards the streak (something graded is on record). */
  bankedToday: boolean;

  /* --- the longer story -------------------------------------------------
     Everything below is history rather than this session — what the rooms
     built around motivation are made of. Gathered here so a layout never
     reaches into a store and the nine can't disagree about the past. */
  /** Recent pieces, newest-played first (groupByPiece over the run history). */
  pieces: PieceGroup[];
  /** Every practised day, "YYYY-MM-DD" → ms. The Chain's grid. */
  daily: Record<string, number>;
  /** Practice-time chain: unbroken days, and whether today is still dark. */
  chain: ChainState;
  /** The long view: hours, pieces, and honest then-vs-now. */
  journey: Journey;
  /** What to do next and why, best first (see studioCoach). */
  coach: CoachAction[];
  /** Open a piece from the history again. Absent when the host didn't wire it. */
  onResumePiece?: (group: PieceGroup) => void;
  /** Jump to a class (a coach action with a deadline on it). Absent when the
   *  host didn't wire it — the action then simply isn't offered. */
  onOpenClass?: (classId: number) => void;

  /* --- the shelf + the room --------------------------------------------- */
  tools: Tool[];
  visibility: StudioVisibility;
  /** The studio is public or friends-only, so the room panel applies. */
  shared: boolean;
  room: StudioRoomState | null;
  signedIn: boolean;

  /* --- what you can do -------------------------------------------------- */
  onLaunch: (tool: Tool) => void;
  onStartStep: (step: PracticeStep) => void;
  onEditSet: () => void;
  onBreakStart: () => void;
  onLeave: () => void;
  /** Absent when signed out — the composer renders read-only. */
  onComment?: (text: string) => Promise<void>;
}

/**
 * A warm line for the top of the room. Read off what's actually true — steps
 * ticked — so it never congratulates you for nothing; the studio should feel
 * like somewhere you're welcome, not a dashboard.
 */
export function greeting(done: number, total: number): string {
  if (!total) return "Your room. Play whatever you like.";
  if (done >= total) return "That's the whole set — lovely playing.";
  if (done > 0) return `${done} down, ${total - done} to go. Keep it rolling.`;
  return "Take your time. Start whenever you're ready.";
}

/** What a step is, in one line — mirrors the practice-set screen's wording. */
export function stepSub(step: PracticeStep): string {
  if (step.kind === "tuning") return "Tune your strings to pitch";
  if (step.kind === "warmup") return "Clean, even tone on open strings";
  if (step.kind === "scales") return "Graded scales & arpeggios";
  if (!stepReady(step)) return "Pick your music first";
  // A scan has no notation behind it, so it opens in the reader, not the grader.
  const activity = step.piece?.kind === "pdf" ? "Read in the sheet reader" : "Graded play-along";
  return stepTitle(step) === step.pieceTitle ? activity : (step.pieceTitle ?? "Your piece");
}

/** What the end of the set is worth, stated from what's actually on record: the
 *  streak turns on a graded run existing for today, not on the set being
 *  finished, so we never promise a day the set alone wouldn't earn. */
export function streakLabel(streak: number, bankedToday: boolean): string {
  if (bankedToday) return `${streak} day streak — today's counted`;
  return streak > 0 ? `Keep your ${streak} day streak alive` : "Play a step to start a streak";
}

/**
 * The session's focus as a ring — the honest percentage: how unbroken today's
 * playing has been (time on task, longest run, interruption cadence — see
 * sessionFocus). Too little played to judge yet → an empty ring and a dash,
 * never a confident number built on ninety seconds.
 */
export function FocusRing({ pct }: { pct: number | null }) {
  return (
    <div className="studio-focus" title="How unbroken this session's playing has been">
      <span
        className="studio-focus-ring"
        style={{ "--p": pct ?? 0 } as CSSProperties}
        role="img"
        aria-label={
          pct == null ? "Focus appears after a few minutes of playing" : `Focus ${pct} percent`
        }
      >
        <span className="studio-focus-in">
          <span className="studio-focus-value">{pct == null ? "—" : pct}</span>
          {pct != null && <span className="studio-focus-unit">%</span>}
        </span>
      </span>
      <span className="studio-focus-label">Focus</span>
    </div>
  );
}

/**
 * One pill on the tool shelf. Module-scope on purpose — the studio clock
 * re-renders the room every second, and a component declared inside the parent
 * would remount each tick and replay the entrance animation.
 */
export function ToolButton({ tool, onLaunch }: { tool: Tool; onLaunch: (tool: Tool) => void }) {
  return (
    <button className={`studio-tool hue-${tool.hue}`} onClick={() => onLaunch(tool)}>
      <span className="studio-tool-icon" aria-hidden="true">
        {tool.icon}
      </span>
      <span className="studio-tool-label">{tool.label}</span>
    </button>
  );
}

/** The set with nothing in it — the same invitation whatever shape the room is
 *  wearing, so an empty set never leaves a layout with a hole in it. */
export function EmptySet({ onEdit }: { onEdit: () => void }) {
  return (
    <>
      <p className="hint studio-set-empty">
        No routine yet — build one and the studio will walk you through it.
      </p>
      <button className="primary" onClick={onEdit}>
        Build my set
      </button>
    </>
  );
}

/**
 * Today's practice set as a PATH you walk down — the classic lobby's tallest
 * block, and the reason the room is open.
 *
 * Steps you've done sit behind you, the one you're on is a card you can start
 * without choosing anything, and the ones ahead are dashed stops you haven't
 * reached. Progress reads as position on a trail rather than a percentage,
 * which is what makes two finished steps feel like momentum instead of "50%".
 * The trail ends at the streak it's protecting.
 *
 * Steps tick themselves off when the activity actually begins — see
 * useDailyProgress and App's markRunningStepDone — so nothing here is a manual
 * checkbox.
 */
export function TodaySet({
  steps,
  done,
  next,
  streak,
  bankedToday,
  onStart,
  onEdit,
}: {
  steps: PracticeStep[];
  done: string[];
  next: PracticeStep | undefined;
  streak: number;
  bankedToday: boolean;
  onStart: (step: PracticeStep) => void;
  onEdit: () => void;
}) {
  const completed = steps.filter((s) => done.includes(s.id)).length;
  const total = steps.length;

  if (!total) {
    return (
      <section className="studio-set is-empty">
        <div className="studio-set-head">
          <h2 className="studio-set-title">Today's set</h2>
        </div>
        <EmptySet onEdit={onEdit} />
      </section>
    );
  }

  return (
    <section className={["studio-set", next ? "" : "is-complete"].join(" ")}>
      <div className="studio-set-head">
        <h2 className="studio-set-title">Today's set</h2>
        {/* Editing the set belongs beside the set's own heading, not stranded
            under the trail where it read as a step you hadn't done yet. */}
        <button className="text-btn studio-set-edit" onClick={onEdit}>
          Edit today's set
        </button>
        <span className="studio-set-count">
          {completed} of {total} done
        </span>
      </div>

      <ol className="studio-trail">
        {steps.map((step, i) => {
          const isDone = done.includes(step.id);
          const isNow = step.id === next?.id;
          return (
            <li
              key={step.id}
              className={[
                "studio-node",
                isNow ? "is-now" : isDone ? "is-done" : "is-todo",
              ].join(" ")}
            >
              <span className="studio-node-dot" aria-hidden="true">
                {isDone ? <CheckIcon /> : isNow ? stepIcon(step.kind) : i + 1}
              </span>
              {isNow ? (
                <button className="studio-now-card" onClick={() => onStart(step)}>
                  <span className="studio-now-kicker">You are here</span>
                  <span className="studio-now-title">{stepTitle(step)}</span>
                  <span className="studio-now-sub">{stepSub(step)}</span>
                  <span className="studio-now-go">
                    <PlayIcon />
                    Start
                  </span>
                </button>
              ) : (
                <button className="studio-node-btn" onClick={() => onStart(step)}>
                  {stepTitle(step)}
                </button>
              )}
            </li>
          );
        })}
      </ol>

      <div className="studio-trail-end">
        <span className="studio-end-dot" aria-hidden="true">
          {next ? <StreakFlame streak={streak} size={20} /> : <CheckIcon />}
        </span>
        <span className="studio-end-label">{streakLabel(streak, bankedToday)}</span>
      </div>
    </section>
  );
}
