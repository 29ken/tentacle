import { useEffect, type ReactNode } from "react";
import {
  MetronomeIcon,
  MicIcon,
  PauseIcon,
  ScoreIcon,
  SearchIcon,
  TargetIcon,
  TuneIcon,
  TuningForkIcon,
} from "../ui/icons.tsx";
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

interface Tool {
  label: string;
  icon: ReactNode;
  hue: string;
  onOpen: keyof StudioViewProps;
}

const TOOLS: Tool[] = [
  { label: "Tuner", icon: <TuneIcon />, hue: "violet", onOpen: "onOpenTuner" },
  { label: "Metronome", icon: <MetronomeIcon />, hue: "cyan", onOpen: "onOpenMetronome" },
  { label: "Scales & arpeggios", icon: <TargetIcon />, hue: "pink", onOpen: "onOpenScales" },
  { label: "Bow control", icon: <TuningForkIcon />, hue: "green", onOpen: "onOpenBowcheck" },
  { label: "Daily practice set", icon: <ScoreIcon />, hue: "blue", onOpen: "onOpenPracticeSet" },
  { label: "Play a piece", icon: <SearchIcon />, hue: "green", onOpen: "onFindMusic" },
  { label: "Lessons", icon: <MicIcon />, hue: "violet", onOpen: "onOpenLessons" },
];

const VIS_LABEL: Record<StudioVisibility, string> = {
  public: "Public studio",
  friends: "Friends only",
  private: "Private studio",
};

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

  return (
    <div className="studio">
      <header className="studio-head">
        <span className={`studio-vis vis-${visibility}`}>{VIS_LABEL[visibility]}</span>
        <div className="studio-clock-wrap">
          <span className="studio-clock-label">Practised today</span>
          <span className={["studio-clock", onBreak ? "is-break" : ""].join(" ")}>
            {formatDuration(today)}
          </span>
          <span className="studio-clock-sub">
            {formatDuration(week)} this week · {formatDuration(totals.lifetimeMs)} all-time
          </span>
        </div>
        {onBreak ? (
          /* Normally unseen — BreakScreen covers the lobby while the clock is
             paused; kept so the header still reads right for that instant. */
          <p className="studio-break" role="status">
            On a break — the practice clock is paused.
          </p>
        ) : (
          <>
            <p className="studio-live" role="status">
              <span className="studio-live-dot" aria-hidden="true" /> Studio open · counting your
              practice
            </p>
            {/* Step away on purpose, rather than waiting out the idle detector. */}
            <button className="studio-break-btn" onClick={startBreak}>
              <PauseIcon />
              Take a break
            </button>
          </>
        )}
      </header>

      <div className="studio-tools">
        {TOOLS.filter((t) => t.onOpen !== "onOpenLessons" || lessonsOn).map((t) => (
          <button key={t.label} className={`studio-tool hue-${t.hue}`} onClick={() => launch(t)}>
            <span className="studio-tool-icon" aria-hidden="true">
              {t.icon}
            </span>
            <span className="studio-tool-label">{t.label}</span>
          </button>
        ))}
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
