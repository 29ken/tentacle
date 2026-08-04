import { useEffect } from "react";
import { CheckIcon, PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import { STEP_TOOL, TOOLS, stepIcon, type Tool } from "./studioTools.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useStudioRoom } from "../state/useStudioPresence.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useLessonsEnabled } from "../state/useLessonsEnabled.ts";
import { stepTitle, usePracticeSet, type PracticeStep } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { dayOf, streakDays } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { useGamification } from "../state/useGamification.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { community } from "../api/community.ts";
import { formatDuration, todayMs, weekMs, type StudioVisibility } from "../state/studioTime.ts";
import { StudioRoom } from "./StudioRoom.tsx";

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

/**
 * A warm line for the top of the room. Read off what's actually true — steps
 * ticked, time on the clock — so it never congratulates you for nothing; the
 * studio should feel like somewhere you're welcome, not a dashboard.
 */
function greeting(done: number, total: number, practisedMs: number): string {
  if (!total) return "Your room. Play whatever you like.";
  if (done >= total) return "That's the whole set — lovely playing.";
  if (done > 0) return `${done} down, ${total - done} to go. Keep it rolling.`;
  if (practisedMs > 0) return "Back for more — pick up where you like.";
  return "Take your time. Start whenever you're ready.";
}

/** What a step is, in one line — mirrors the practice-set screen's wording. */
function stepSub(step: PracticeStep): string {
  if (step.kind === "tuning") return "Tune your strings to pitch";
  if (step.kind === "warmup") return "Clean, even tone on open strings";
  if (step.kind === "scales") return "Graded scales & arpeggios";
  if (!step.pieceXml) return "Pick your music first";
  return stepTitle(step) === step.pieceTitle ? "Graded play-along" : (step.pieceTitle ?? "Your piece");
}

/**
 * Today's practice set as a PATH you walk down — the reason the room is open,
 * so it's the tallest thing on the page.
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
function TodaySet({
  steps,
  done,
  streak,
  bankedToday,
  onStart,
  onEdit,
}: {
  steps: PracticeStep[];
  done: string[];
  streak: number;
  /** Today already counts towards the streak (something graded is on record). */
  bankedToday: boolean;
  onStart: (step: PracticeStep) => void;
  onEdit: () => void;
}) {
  const completed = steps.filter((s) => done.includes(s.id)).length;
  const total = steps.length;
  // The first unticked step is where you're standing; undefined once it's done.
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

  // What the end of the trail is worth. Stated from what's actually on record:
  // the streak turns on a graded run existing for today, not on the set being
  // finished, so we never promise a day the set alone wouldn't earn.
  const endLabel = bankedToday
    ? `${streak} day streak — today's counted`
    : streak > 0
      ? `Keep your ${streak} day streak alive`
      : "Play a step to start a streak";

  return (
    <section className={["studio-set", next ? "" : "is-complete"].join(" ")}>
      <div className="studio-set-head">
        <h2 className="studio-set-title">Today's set</h2>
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
        <span className="studio-end-label">{endLabel}</span>
      </div>

      <button className="text-btn studio-set-edit" onClick={onEdit}>
        Edit today's set
      </button>
    </section>
  );
}

/**
 * One pill on the "Anytime" strip. Module-scope on purpose — the studio clock
 * re-renders the lobby every second, and a component declared inside the parent
 * would remount each tick and replay the entrance animation.
 */
function ToolButton({ tool, onLaunch }: { tool: Tool; onLaunch: (tool: Tool) => void }) {
  // Quick tools are pills; an Anytime activity is a card you can read.
  if (tool.group === "quick") {
    return (
      <button className={`studio-tool hue-${tool.hue}`} onClick={() => onLaunch(tool)}>
        <span className="studio-tool-icon" aria-hidden="true">
          {tool.icon}
        </span>
        {tool.label}
      </button>
    );
  }
  return (
    <button className={`studio-card hue-${tool.hue}`} onClick={() => onLaunch(tool)}>
      <span className="studio-card-icon" aria-hidden="true">
        {tool.icon}
      </span>
      <span className="studio-card-label">{tool.label}</span>
      {tool.blurb && <span className="studio-card-blurb">{tool.blurb}</span>}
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
  const lessonsOn = useLessonsEnabled((s) => s.enabled);
  // The streak the path is protecting — same reckoning the studio door uses
  // (KaraokeView), so the number doesn't change when you walk through it.
  const runs = useHistory((s) => s.runs);
  const frozenDays = useGamification((s) => s.frozenDays);
  const streakOverride = useStreakOverride((s) => s.value);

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

  if (!session) return null;

  const { visibility } = session;
  const today = todayMs(totals);
  const week = weekMs(totals);
  const shared = visibility !== "private";
  const streak =
    streakOverride != null ? streakOverride : streakDays(runs, new Date(), new Set(frozenDays));
  // Whether today is already on the streak's record. streakDays anchors on
  // today only when a run exists for it, so this is the same test it makes —
  // and it's what decides whether the trail's end promises a day or protects one.
  const bankedToday = runs.some((r) => dayOf(r.date) === dayOf(new Date().toISOString()));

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

  // Lessons is deferred pre-revenue — the pill shows only for accounts the
  // server allows (internal/demo). Everyone else never sees this entry point.
  const visible = TOOLS.filter((t) => t.onOpen !== "onOpenLessons" || lessonsOn);

  return (
    <div className="studio">
      <header className="studio-head">
        <div className="studio-clock-wrap">
          <span className="studio-clock-label">Practised today</span>
          <span className={["studio-clock", onBreak ? "is-break" : ""].join(" ")}>
            {formatDuration(today)}
          </span>
          <p className="studio-greeting">
            {greeting(steps.filter((s) => doneToday.includes(s.id)).length, steps.length, today)}
          </p>
          <span className="studio-head-meta">
            {onBreak ? (
              /* Normally unseen — BreakScreen covers the lobby while the clock
                 is paused; kept so the header still reads right for that
                 instant. */
              <span className="studio-break" role="status">
                On a break
              </span>
            ) : (
              <span className="studio-live" role="status">
                <span className="studio-live-dot" aria-hidden="true" /> Counting your practice
              </span>
            )}
            <span>{formatDuration(week)} this week</span>
            {shared && (
              <span className={`studio-vis vis-${visibility}`}>{VIS_LABEL[visibility]}</span>
            )}
          </span>
        </div>

        <div className="studio-head-right">
          {streak > 0 && (
            <span className="studio-streak" title={`${streak} day practice streak`}>
              <StreakFlame streak={streak} size={20} />
              {streak}
            </span>
          )}
          {/* Step away on purpose, rather than waiting out the idle detector. */}
          {!onBreak && (
            <button className="studio-break-btn" onClick={startBreak}>
              <PauseIcon />
              Break
            </button>
          )}
        </div>
      </header>

      {/* Above the path on purpose: it answers "I'd rather just play something"
          before the routine makes its case. Two real choices, so they're cards
          you can read rather than another row of pills. */}
      <div className="studio-anytime">
        <h2 className="studio-sec">Anytime</h2>
        <div className="studio-cards">
          {visible
            .filter((t) => t.group === "anytime")
            .map((t) => (
              <ToolButton key={t.label} tool={t} onLaunch={launch} />
            ))}
        </div>
      </div>

      <TodaySet
        steps={steps}
        done={doneToday}
        streak={streak}
        bankedToday={bankedToday}
        onStart={startStep}
        onEdit={props.onOpenPracticeSet}
      />

      {/* Setup you reach for mid-practice — parked at the foot, where a tool you
          use for ten seconds belongs. */}
      <div className="studio-quick">
        <h2 className="studio-sec">Quick tools</h2>
        <div className="studio-chips">
          {visible
            .filter((t) => t.group === "quick")
            .map((t) => (
              <ToolButton key={t.label} tool={t} onLaunch={launch} />
            ))}
        </div>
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
