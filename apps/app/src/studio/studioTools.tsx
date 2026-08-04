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
import type { StepKind } from "../state/usePracticeSet.ts";
import type { StudioToolProps } from "./StudioView.tsx";

/**
 * The studio's tool shelf — shared so the lobby tiles and the leave summary
 * agree on names and icons. The `label` is also what gets journaled into the
 * session timeline, which is how the summary looks an icon back up.
 *
 * The shelf is the studio's SECOND half. Today's practice set leads the lobby
 * (see StudioView's TodaySet) and these are what you reach for outside it, so
 * "Daily practice set" is deliberately absent here — it isn't one tool among
 * seven any more, it's the page.
 *
 * `size` ranks what's left by how much of a session it actually carries, and
 * the lobby renders each rank differently:
 *   • "row"  — a whole practice activity: wide, blurbed, top of the shelf;
 *   • "tile" — a focused drill, half-width;
 *   • "chip" — a setup utility you touch for ten seconds (tuner, metronome).
 */
export interface Tool {
  label: string;
  icon: ReactNode;
  hue: string;
  size: "row" | "tile" | "chip";
  /** One line under the label — rows and tiles show it, chips don't. */
  blurb?: string;
  onOpen: keyof StudioToolProps;
}

export const TOOLS: Tool[] = [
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
 *  ship — an old session's timeline still has to render. (Sessions journaled
 *  before the shelf was ranked carry "Daily practice set"; it resolves to null
 *  and the summary's generic score icon, which is the icon it always had.) */
export function toolIcon(label: string): ReactNode | null {
  return BY_LABEL.get(label)?.icon ?? null;
}

/**
 * The tool a practice-set step actually opens. Two jobs:
 *   • presence + the session journal report the tool's own name, so a step run
 *     from the set reads the same as the tool opened straight off the shelf
 *     (and the leave summary can find an icon for it);
 *   • the set's step rows borrow that tool's icon, so "Tune up" in the set and
 *     the "Tuner" chip below it are the same picture on the same screen.
 */
export const STEP_TOOL: Record<StepKind, string> = {
  tuning: "Tuner",
  warmup: "Bow control",
  scales: "Scales & arpeggios",
  piece: "Play a piece",
};

/** The icon for a practice-set step, taken from the tool it opens — except a
 *  `piece` step, which already HAS its music: the shelf's magnifying glass means
 *  "go find something", which is the opposite of what the step is asking. */
export function stepIcon(kind: StepKind): ReactNode | null {
  return kind === "piece" ? <ScoreIcon /> : toolIcon(STEP_TOOL[kind]);
}
