import { useEffect, type CSSProperties } from "react";
import { CheckIcon, ChevronRightIcon, PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { STEP_TOOL, TOOLS, stepIcon, type Tool } from "./studioTools.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useStudioRoom } from "../state/useStudioPresence.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useLessonsEnabled } from "../state/useLessonsEnabled.ts";
import { stepTitle, usePracticeSet, type PracticeStep } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { community } from "../api/community.ts";
import { formatDuration, todayMs, weekMs, type StudioVisibility } from "../state/studioTime.ts";
import { StudioRoom } from "./StudioRoom.tsx";
import { useLobbyPlayingMonitor } from "./useLobbyPlayingMonitor.ts";

/** The shelf's openers — every one a bare `() => void`, so a Tool can name one. */
export interface StudioToolProps {
  onOpenTuner: () => void;
  onOpenMetronome: () => void;
  onOpenScales: () => void;
  onOpenBowcheck: () => void;
  onOpenPracticeSet: () => void;
  /** Browse the library for a piece to play along to (stays inside the studio flow). */
  onFindMusic: () => void;
  /** Open the Lessons tool (record → transcribe → summarize). */
  onOpenLessons: () => void;
}

export interface StudioViewProps extends StudioToolProps {
  /**
   * Start one step of today's set. Only a `piece` step truly needs this — it
   * carries its own MusicXML, and loading that is the app router's job; the
   * other kinds are just their tool, so they go through the openers above.
   *
   * Optional on purpose: without it a piece step falls back to opening the
   * practice-set screen, which keeps this file working on its own (and keeps
   * the studio and karaoke halves of this change independently mergeable).
   */
  onStartStep?: (step: PracticeStep) => void;
}

const VIS_LABEL: Record<StudioVisibility, string> = {
  public: "Public studio",
  friends: "Friends only",
  private: "Private studio",
};

/** What a step is, in one line — mirrors the practice-set screen's wording. */
function stepSub(step: PracticeStep): string {
  if (step.kind === "tuning") return "Tune your strings to pitch";
  if (step.kind === "warmup") return "Clean, even tone on open strings";
  if (step.kind === "scales") return "Graded scales & arpeggios";
  if (!step.pieceXml) return "Pick your music first";
  return stepTitle(step) === step.pieceTitle ? "Graded play-along" : (step.pieceTitle ?? "Your piece");
}

/**
 * Today's practice set, run from inside the studio — the reason the room is
 * open, so it leads the lobby instead of hiding behind a tile.
 *
 * It's one list, not a hero card plus an agenda: the step you're up to is
 * expanded *in place*, so you can see it inside the routine (what's already
 * ticked, what's still coming) and start it without choosing anything. Steps
 * tick themselves off when the activity actually begins — see
 * useDailyProgress and App's markRunningStepDone — so nothing here is a manual
 * checkbox.
 */
function TodaySet({
  steps,
  done,
  onStart,
  onEdit,
}: {
  steps: PracticeStep[];
  done: string[];
  onStart: (step: PracticeStep) => void;
  onEdit: () => void;
}) {
  const completed = steps.filter((s) => done.includes(s.id)).length;
  const total = steps.length;
  const pct = total ? Math.round((completed / total) * 100) : 0;
  // The first unticked step is what you're up to; undefined once the set is done.
  const next = steps.find((s) => !done.includes(s.id));

  if (!total) {
    return (
      <section className="studio-set is-empty">
        <div className="studio-set-head">
          <h2 className="studio-set-title">Today's set</h2>
        </div>
        <p className="hint studio-set-empty">
          No routine yet — build one and the studio will walk you through it.
        </p>
        <button className="primary" onClick={onEdit}>
          Build my set
        </button>
      </section>
    );
  }

  return (
    <section className="studio-set">
      <div className="studio-set-head">
        <h2 className="studio-set-title">Today's set</h2>
        <span className="hb-ring" style={{ "--p": pct } as CSSProperties} aria-hidden="true">
          <span className="hb-ring-label">
            {completed}/{total}
          </span>
        </span>
      </div>

      {!next && (
        <p className="studio-set-complete">
          <CheckIcon />
          Set complete — anything below is a bonus.
        </p>
      )}

      <ol className="studio-set-list">
        {steps.map((step, i) => {
          const isDone = done.includes(step.id);
          const isNext = step.id === next?.id;
          return (
            <li
              key={step.id}
              className={["studio-step", isNext ? "is-next" : "", isDone ? "is-done" : ""].join(" ")}
            >
              <button className="studio-step-btn" onClick={() => onStart(step)}>
                <span className="studio-step-mark" aria-hidden="true">
                  {isDone ? <CheckIcon /> : isNext ? stepIcon(step.kind) : i + 1}
                </span>
                <span className="studio-step-text">
                  {isNext && <span className="studio-step-kicker">Up next</span>}
                  <span className="studio-step-label">{stepTitle(step)}</span>
                  {isNext && <span className="studio-step-sub">{stepSub(step)}</span>}
                </span>
                {isNext ? (
                  <span className="studio-step-start">
                    <PlayIcon />
                    Start
                  </span>
                ) : (
                  <ChevronRightIcon />
                )}
              </button>
            </li>
          );
        })}
      </ol>

      <button className="text-btn studio-set-edit" onClick={onEdit}>
        Edit today's set
      </button>
    </section>
  );
}

/**
 * One entry on the tool shelf, shaped by its rank: a wide blurbed row, a
 * half-width tile, or a bare chip. Module-scope on purpose — the studio clock
 * re-renders the lobby every second, and a component declared inside the parent
 * would remount each tick and replay the entrance animation.
 */
function ToolButton({
  tool,
  delayMs,
  onLaunch,
}: {
  tool: Tool;
  delayMs: number;
  onLaunch: (tool: Tool) => void;
}) {
  return (
    <button
      className={`studio-tool is-${tool.size} hue-${tool.hue}`}
      /* Staggered by shelf position, so the tools deal themselves out in
         importance order when the lobby opens. */
      style={{ animationDelay: `${delayMs}ms` }}
      onClick={() => onLaunch(tool)}
    >
      <span className="studio-tool-icon" aria-hidden="true">
        {tool.icon}
      </span>
      <span className="studio-tool-text">
        <span className="studio-tool-label">{tool.label}</span>
        {tool.size !== "chip" && tool.blurb && (
          <span className="studio-tool-blurb">{tool.blurb}</span>
        )}
      </span>
      {tool.size === "row" && <ChevronRightIcon />}
    </button>
  );
}

/**
 * The Studio — your personal practice room, opened from the Karaoke tab. It
 * tracks how long you practise (pausing on a break when you go quiet — see
 * useStudioTicker) and is the launch pad for every practice tool. When it's
 * public/friends, the panel below shows who's dropped in to watch + a comment
 * wall (presence published by useStudioPresence).
 */
export function StudioView(props: StudioViewProps) {
  const session = useStudioSession((s) => s.session);
  const onBreak = useStudioSession((s) => s.onBreak);
  const totals = useStudioSession((s) => s.totals);
  const leave = useStudioSession((s) => s.leave);
  const startBreak = useStudioSession((s) => s.startBreak);
  const setActiveTool = useStudioSession((s) => s.setActiveTool);
  const adopt = useStudioSession((s) => s.adopt);
  const room = useStudioRoom((s) => s.room);
  const token = useCommunityAuth((s) => s.token);
  const me = useCommunityAuth((s) => s.user);
  const steps = usePracticeSet((s) => s.steps);
  const doneToday = useDailyProgress((s) => s.done);
  const refreshProgress = useDailyProgress((s) => s.refresh);
  // Lessons is deferred pre-revenue — the tile shows only for accounts the server
  // allows (internal/demo). Everyone else never sees this entry point.
  const lessonsOn = useLessonsEnabled((s) => s.enabled);

  // Showing the lobby = not inside a tool right now; clear what we report.
  useEffect(() => {
    setActiveTool("");
  }, [setActiveTool]);

  // Standing in the room claims an ambient (auto-started) session — from here
  // on the full studio experience applies (break screen, practice lock).
  useEffect(() => {
    adopt();
  }, [adopt]);

  // Re-sync today's ticks on entry, so a studio left open overnight doesn't show
  // yesterday's set as finished.
  useEffect(() => refreshProgress(), [refreshProgress]);

  // Keep the practice clock running when the user plays in the lobby without
  // opening a tool: a lightweight loudness listener feeds the "is playing" signal
  // (see useLobbyPlayingMonitor). Only active while this lobby is mounted.
  useLobbyPlayingMonitor();

  if (!session) return null;

  const { visibility } = session;
  const today = todayMs(totals);
  const week = weekMs(totals);
  const shared = visibility !== "private";

  const launch = (tool: Tool) => {
    // Report what we're practising to anyone watching, then open the tool.
    setActiveTool(tool.label);
    props[tool.onOpen]();
  };

  // Start a step of today's set. Tuning/warm-up/scales ARE their tool, so they
  // go through the same openers the shelf uses — and they still tick off,
  // because App checks off the first unfinished step of the matching kind when
  // the activity begins. A `piece` step carries its own music, so it needs the
  // router (onStartStep); without it we fall back to the practice-set screen,
  // which is also where a piece step with no music chosen has to go.
  const startStep = (step: PracticeStep) => {
    if (step.kind === "piece" && (!step.pieceXml || !props.onStartStep)) {
      return props.onOpenPracticeSet();
    }
    setActiveTool(STEP_TOOL[step.kind]);
    if (step.kind === "tuning") return props.onOpenTuner();
    if (step.kind === "warmup") return props.onOpenBowcheck();
    if (step.kind === "scales") return props.onOpenScales();
    props.onStartStep?.(step);
  };

  const postComment =
    token && me
      ? async (text: string) => {
          const fresh = await community.addStudioComment(token, me.username, text);
          useStudioRoom.getState().setRoom(fresh);
        }
      : undefined;

  // The shelf, split by rank (see studioTools). Lessons is deferred pre-revenue,
  // so it only joins the list for allowed accounts.
  const visible = TOOLS.filter((t) => t.onOpen !== "onOpenLessons" || lessonsOn);
  const bySize = (size: Tool["size"]) => visible.filter((t) => t.size === size);
  const tile = (t: Tool) => (
    <ToolButton key={t.label} tool={t} delayMs={visible.indexOf(t) * 45} onLaunch={launch} />
  );

  return (
    <div className="studio">
      <header className="studio-head">
        <div className="studio-head-status">
          <span className={`studio-vis vis-${visibility}`}>{VIS_LABEL[visibility]}</span>
          {onBreak ? (
            /* Normally unseen — BreakScreen covers the lobby while the clock is
               paused; kept so the header still reads right for that instant. */
            <p className="studio-break" role="status">
              On a break
            </p>
          ) : (
            <p className="studio-live" role="status">
              <span className="studio-live-dot" aria-hidden="true" /> Counting your practice
            </p>
          )}
        </div>

        <div className="studio-head-main">
          <div className="studio-clock-wrap">
            <span className="studio-clock-label">Practised today</span>
            <span className={["studio-clock", onBreak ? "is-break" : ""].join(" ")}>
              {formatDuration(today)}
            </span>
          </div>
          {/* Step away on purpose, rather than waiting out the idle detector. */}
          {!onBreak && (
            <button className="studio-break-btn" onClick={startBreak}>
              <PauseIcon />
              Break
            </button>
          )}
        </div>

        <div className="studio-head-totals">
          <span className="studio-total">
            <b>{formatDuration(week)}</b>this week
          </span>
          <span className="studio-total">
            <b>{formatDuration(totals.lifetimeMs)}</b>all-time
          </span>
        </div>
      </header>

      <TodaySet
        steps={steps}
        done={doneToday}
        onStart={startStep}
        onEdit={props.onOpenPracticeSet}
      />

      <div className="studio-shelf">
        <h2 className="studio-shelf-head">Or work on something else</h2>
        <div className="studio-rows">{bySize("row").map(tile)}</div>
        <div className="studio-grid">{bySize("tile").map(tile)}</div>

        <h2 className="studio-shelf-head">Set up</h2>
        <div className="studio-chips">{bySize("chip").map(tile)}</div>
      </div>

      {shared &&
        (room ? (
          <StudioRoom room={room} onComment={postComment} />
        ) : (
          <p className="hint" style={{ textAlign: "center", margin: 0 }}>
            {token
              ? "Sharing your studio — others can drop in to watch."
              : "Sign in to share your studio with others."}
          </p>
        ))}

      <button className="studio-leave text-btn" onClick={leave}>
        Leave studio
      </button>
    </div>
  );
}
