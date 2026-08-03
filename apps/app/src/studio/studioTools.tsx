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
 *
 * `size` ranks a tool by how much of a practice session it actually carries, and
 * the lobby renders each rank differently (see StudioView):
 *   • "row"  — a whole practice activity: wide, blurbed, top of the shelf;
 *   • "tile" — a focused drill, half-width;
 *   • "chip" — a setup utility you touch for ten seconds (tuner, metronome).
 * Everything below a row is deliberately quieter: the shelf should read as
 * "here's what to practise", not as seven equal buttons.
 */
export interface Tool {
  label: string;
  icon: ReactNode;
  hue: string;
  size: "row" | "tile" | "chip";
  /** One line under the label — rows and tiles show it, chips don't. */
  blurb?: string;
  onOpen: keyof StudioViewProps;
}

export const TOOLS: Tool[] = [
  {
    label: "Daily practice set",
    icon: <ScoreIcon />,
    hue: "blue",
    size: "row",
    blurb: "Tune, warm up, scales, then your piece",
    onOpen: "onOpenPracticeSet",
  },
  {
    label: "Play a piece",
    icon: <SearchIcon />,
    hue: "green",
    size: "row",
    blurb: "Play along to anything in your library",
    onOpen: "onFindMusic",
  },
  {
    label: "Scales & arpeggios",
    icon: <TargetIcon />,
    hue: "pink",
    size: "tile",
    blurb: "Graded, in any key",
    onOpen: "onOpenScales",
  },
  {
    label: "Bow control",
    icon: <TuningForkIcon />,
    hue: "green",
    size: "tile",
    blurb: "Open strings, even strokes",
    onOpen: "onOpenBowcheck",
  },
  {
    label: "Lessons",
    icon: <MicIcon />,
    hue: "violet",
    size: "tile",
    blurb: "Record a lesson, get the notes",
    onOpen: "onOpenLessons",
  },
  { label: "Tuner", icon: <TuneIcon />, hue: "violet", size: "chip", onOpen: "onOpenTuner" },
  {
    label: "Metronome",
    icon: <MetronomeIcon />,
    hue: "cyan",
    size: "chip",
    onOpen: "onOpenMetronome",
  },
];

const BY_LABEL = new Map(TOOLS.map((t) => [t.label, t]));

/** The tile's own icon for a journaled tool name, or null for one we no longer
 *  ship — an old session's timeline still has to render. */
export function toolIcon(label: string): ReactNode | null {
  return BY_LABEL.get(label)?.icon ?? null;
}
