import type { ReactNode } from "react";
import {
  MetronomeIcon,
  ScanIcon,
  ScoreIcon,
  SearchIcon,
  TargetIcon,
  TuneIcon,
  TuningForkIcon,
} from "../ui/icons.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatDuration, todayMs, weekMs } from "../state/studioTime.ts";

export interface StudioViewProps {
  onOpenTuner: () => void;
  onOpenMetronome: () => void;
  onOpenScales: () => void;
  onOpenBowcheck: () => void;
  onOpenPracticeSet: () => void;
  /** Browse the library for a piece to play along to. */
  onFindMusic: () => void;
  /** Import your own sheet music (OMR). */
  onImport: () => void;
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
  { label: "Find a piece", icon: <SearchIcon />, hue: "green", onOpen: "onFindMusic" },
  { label: "My sheet music", icon: <ScanIcon />, hue: "cyan", onOpen: "onImport" },
];

/**
 * The Studio — your personal practice room, opened from the Karaoke tab. It
 * tracks how long you practise (pausing on a break when you go quiet — see
 * useStudioTicker) and is the launch pad for every practice tool. Sharing the
 * room (public / friends-only) and hopping into others' studios arrive in a
 * later phase; for now it's your private practice timer + tool grid.
 */
export function StudioView(props: StudioViewProps) {
  const session = useStudioSession((s) => s.session);
  const onBreak = useStudioSession((s) => s.onBreak);
  const totals = useStudioSession((s) => s.totals);
  const leave = useStudioSession((s) => s.leave);

  if (!session) return null;

  const today = todayMs(totals);
  const week = weekMs(totals);

  return (
    <div className="studio">
      <header className="studio-head">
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
          <p className="studio-break" role="status">
            On a break — start playing to resume the clock.
          </p>
        ) : (
          <p className="studio-live" role="status">
            <span className="studio-live-dot" aria-hidden="true" /> Studio open · counting your
            practice
          </p>
        )}
      </header>

      <div className="studio-tools">
        {TOOLS.map((t) => (
          <button
            key={t.label}
            className={`studio-tool hue-${t.hue}`}
            onClick={props[t.onOpen]}
          >
            <span className="studio-tool-icon" aria-hidden="true">
              {t.icon}
            </span>
            <span className="studio-tool-label">{t.label}</span>
          </button>
        ))}
      </div>

      <button className="studio-leave text-btn" onClick={leave}>
        Leave studio
      </button>
    </div>
  );
}
