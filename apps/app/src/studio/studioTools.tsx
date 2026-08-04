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
 * Every name the studio has ever journaled, with its icon. Kept separate from
 * TOOLS because the session timeline has to render labels we no longer offer as
 * buttons ("Bow control", "Scales & arpeggios" and "Daily practice set" all
 * predate the current shelf) — an old session's summary still has to look right.
 */
const ICONS: Record<string, ReactNode> = {
  "Play a piece": <SearchIcon />,
  Fundamentals: <TargetIcon />,
  Lessons: <MicIcon />,
  Tuner: <TuneIcon />,
  Metronome: <MetronomeIcon />,
  // Retired as buttons, still journaled by older sessions and by set steps.
  "Bow control": <TuningForkIcon />,
  "Scales & arpeggios": <TargetIcon />,
  "Daily practice set": <ScoreIcon />,
};

/**
 * What the studio offers outside today's routine, in two groups:
 *
 *   • "anytime" — a whole practice activity you might choose instead of the
 *     set. Big cards, because these are real decisions.
 *   • "quick"   — ten-second setup you reach for mid-practice. Small pills,
 *     parked below the path.
 *
 * Scales and bow control are gone as separate entries: they're both technique
 * work, so they read as one idea — **Fundamentals** — which is also what the
 * app already calls that screen (scales/ScalePractice.tsx). "Daily practice
 * set" isn't here at all; it isn't one option among several, it's the page.
 */
export interface Tool {
  label: string;
  icon: ReactNode;
  hue: string;
  group: "anytime" | "quick";
  /** One line under the label — the big Anytime cards show it, pills don't. */
  blurb?: string;
  onOpen: keyof StudioToolProps;
}

export const TOOLS: Tool[] = [
  {
    label: "Play a piece",
    icon: ICONS["Play a piece"],
    hue: "green",
    group: "anytime",
    blurb: "Anything in your library",
    onOpen: "onFindMusic",
  },
  {
    label: "Fundamentals",
    icon: ICONS.Fundamentals,
    hue: "pink",
    group: "anytime",
    blurb: "Scales, arpeggios & bow work",
    onOpen: "onOpenScales",
  },
  {
    label: "Lessons",
    icon: ICONS.Lessons,
    hue: "violet",
    group: "anytime",
    blurb: "Record one, get the notes",
    onOpen: "onOpenLessons",
  },
  { label: "Tuner", icon: ICONS.Tuner, hue: "violet", group: "quick", onOpen: "onOpenTuner" },
  {
    label: "Metronome",
    icon: ICONS.Metronome,
    hue: "cyan",
    group: "quick",
    onOpen: "onOpenMetronome",
  },
];

/** The icon for a journaled tool name, or null for one we've never shipped —
 *  an old session's timeline still has to render. */
export function toolIcon(label: string): ReactNode | null {
  return ICONS[label] ?? null;
}

/**
 * The tool a practice-set step actually opens. Presence and the session journal
 * report this name, so a step run from the path reads the same as the activity
 * opened any other way — and the summary can find an icon for it.
 *
 * `warmup` still reports "Bow control": it opens the bow-control screen, and
 * calling it "Fundamentals" in the timeline would hide which one you did.
 */
export const STEP_TOOL: Record<StepKind, string> = {
  tuning: "Tuner",
  warmup: "Bow control",
  scales: "Scales & arpeggios",
  piece: "Play a piece",
};

/** The icon for a practice-set step. A `piece` step is the exception: it already
 *  HAS its music, and the "Play a piece" magnifying glass means "go find
 *  something", which is the opposite of what the step is asking. */
export function stepIcon(kind: StepKind): ReactNode | null {
  return kind === "piece" ? <ScoreIcon /> : toolIcon(STEP_TOOL[kind]);
}
