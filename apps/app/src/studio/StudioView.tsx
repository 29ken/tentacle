import { useEffect } from "react";
import { ChevronRightIcon, PauseIcon } from "../ui/icons.tsx";
import { TOOLS, type Tool } from "./studioTools.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useStudioRoom } from "../state/useStudioPresence.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useLessonsEnabled } from "../state/useLessonsEnabled.ts";
import { community } from "../api/community.ts";
import { formatDuration, todayMs, weekMs, type StudioVisibility } from "../state/studioTime.ts";
import { StudioRoom } from "./StudioRoom.tsx";
import { useLobbyPlayingMonitor } from "./useLobbyPlayingMonitor.ts";

export interface StudioViewProps {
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

const VIS_LABEL: Record<StudioVisibility, string> = {
  public: "Public studio",
  friends: "Friends only",
  private: "Private studio",
};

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

      <div className="studio-shelf">
        <h2 className="studio-shelf-head">What are you working on?</h2>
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
