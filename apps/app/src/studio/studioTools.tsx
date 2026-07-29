import type { ReactNode } from "react";
import {
  MetronomeIcon,
  MicIcon,
  ScoreIcon,
  SearchIcon,
  TargetIcon,
  TuneIcon,
  TuningForkIcon,
} from "../ui/icons.tsx";
import type { StudioViewProps } from "./StudioView.tsx";

/**
 * The studio's tool shelf — shared so the lobby tiles and the leave summary
 * agree on names and icons. The `label` is also what gets journaled into the
 * session timeline, which is how the summary looks an icon back up.
 */
export interface Tool {
  label: string;
  icon: ReactNode;
  hue: string;
  onOpen: keyof StudioViewProps;
}

export const TOOLS: Tool[] = [
  { label: "Tuner", icon: <TuneIcon />, hue: "violet", onOpen: "onOpenTuner" },
  { label: "Metronome", icon: <MetronomeIcon />, hue: "cyan", onOpen: "onOpenMetronome" },
  { label: "Scales & arpeggios", icon: <TargetIcon />, hue: "pink", onOpen: "onOpenScales" },
  { label: "Bow control", icon: <TuningForkIcon />, hue: "green", onOpen: "onOpenBowcheck" },
  { label: "Daily practice set", icon: <ScoreIcon />, hue: "blue", onOpen: "onOpenPracticeSet" },
  { label: "Play a piece", icon: <SearchIcon />, hue: "green", onOpen: "onFindMusic" },
  { label: "Lessons", icon: <MicIcon />, hue: "violet", onOpen: "onOpenLessons" },
];

const BY_LABEL = new Map(TOOLS.map((t) => [t.label, t]));

/** The tile's own icon for a journaled tool name, or null for one we no longer
 *  ship — an old session's timeline still has to render. */
export function toolIcon(label: string): ReactNode | null {
  return BY_LABEL.get(label)?.icon ?? null;
}
