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
 * The studio's "Anytime" strip — everything you can reach outside today's
 * routine. Shared so the strip and the leave summary agree on names and icons;
 * the `label` is also what gets journaled into the session timeline, which is
 * how the summary looks an icon back up.
 *
 * All one size, deliberately. The path (today's set) is what the room is
 * asking you to do, so the alternatives are a single strip of small pills that
 * can't outweigh it — "Daily practice set" isn't in here at all, because it
 * isn't one tool among several any more, it's the page. Order is by weight,
 * which is why the tuner and metronome come last: they're ten-second setup.
 */
export interface Tool {
  label: string;
  icon: ReactNode;
  hue: string;
  onOpen: keyof StudioToolProps;
}

export const TOOLS: Tool[] = [
  { label: "Play a piece", icon: <SearchIcon />, hue: "green", onOpen: "onFindMusic" },
  { label: "Scales & arpeggios", icon: <TargetIcon />, hue: "pink", onOpen: "onOpenScales" },
  { label: "Bow control", icon: <TuningForkIcon />, hue: "green", onOpen: "onOpenBowcheck" },
  { label: "Lessons", icon: <MicIcon />, hue: "violet", onOpen: "onOpenLessons" },
  { label: "Tuner", icon: <TuneIcon />, hue: "violet", onOpen: "onOpenTuner" },
  { label: "Metronome", icon: <MetronomeIcon />, hue: "cyan", onOpen: "onOpenMetronome" },
];

const BY_LABEL = new Map(TOOLS.map((t) => [t.label, t]));

/** The tool's own icon for a journaled name, or null for one we no longer show
 *  in the strip — an old session's timeline still has to render. (Sessions
 *  journaled before this carry "Daily practice set"; it resolves to null and
 *  the summary's generic score icon, which is the icon it always had.) */
export function toolIcon(label: string): ReactNode | null {
  return BY_LABEL.get(label)?.icon ?? null;
}

/**
 * The tool a practice-set step actually opens. Two jobs:
 *   • presence + the session journal report the tool's own name, so a step run
 *     from the path reads the same as the tool opened straight from the strip
 *     (and the leave summary can find an icon for it);
 *   • the path's dots borrow that tool's icon, so "Tune up" on the trail and
 *     the "Tuner" pill above it are the same picture on the same screen.
 */
export const STEP_TOOL: Record<StepKind, string> = {
  tuning: "Tuner",
  warmup: "Bow control",
  scales: "Scales & arpeggios",
  piece: "Play a piece",
};

/** The icon for a practice-set step, taken from the tool it opens — except a
 *  `piece` step, which already HAS its music: the strip's magnifying glass means
 *  "go find something", which is the opposite of what the step is asking. */
export function stepIcon(kind: StepKind): ReactNode | null {
  return kind === "piece" ? <ScoreIcon /> : toolIcon(STEP_TOOL[kind]);
}
