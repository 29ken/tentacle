import type { ReactNode } from "react";
import {
  MetronomeIcon,
  MicIcon,
  OpenStringsIcon,
  ScoreIcon,
  SearchIcon,
  TargetIcon,
  TunerIcon,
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
  Tuner: <TunerIcon />,
  Metronome: <MetronomeIcon />,
  // Retired as buttons, still journaled by older sessions and by set steps.
  "Bow control": <OpenStringsIcon />,
  "Scales & arpeggios": <TargetIcon />,
  "Daily practice set": <ScoreIcon />,
};

/**
 * The studio's tool row — one flat strip under the stat header, in the order
 * you reach for them.
 *
 * Scales and bow control are one entry, **Fundamentals**, because they're both
 * technique work and that is already what the app calls that screen
 * (scales/ScalePractice.tsx). "Daily practice set" isn't here at all: it isn't
 * one option among several, it's the page.
 */
export interface Tool {
  label: string;
  icon: ReactNode;
  hue: string;
  onOpen: keyof StudioToolProps;
}

export const TOOLS: Tool[] = [
  { label: "Tuner", icon: ICONS.Tuner, hue: "violet", onOpen: "onOpenTuner" },
  { label: "Metronome", icon: ICONS.Metronome, hue: "cyan", onOpen: "onOpenMetronome" },
  { label: "Play a piece", icon: ICONS["Play a piece"], hue: "green", onOpen: "onFindMusic" },
  { label: "Fundamentals", icon: ICONS.Fundamentals, hue: "pink", onOpen: "onOpenScales" },
  { label: "Lessons", icon: ICONS.Lessons, hue: "violet", onOpen: "onOpenLessons" },
];

/** The icon for a journaled tool name, or null for one we've never shipped —
 *  an old session's timeline still has to render. */
export function toolIcon(label: string): ReactNode | null {
  return ICONS[label] ?? null;
}

/**
 * What the leave summary calls a stretch of time. The journal records the
 * *door* you went through; the report is about the *work* — twenty minutes
 * behind "Play a piece" was repertoire, and the scales screen is the same
 * scales screen whether you reached it from the Fundamentals pill or from a
 * practice-set step, so both fold onto one line. Anything absent keeps its own
 * name, which is why old sessions still read correctly.
 */
const ACTIVITY: Record<string, string> = {
  "Play a piece": "Repertoire",
  Fundamentals: "Scales",
  "Scales & arpeggios": "Scales",
  Tuner: "Tuning",
  "Daily practice set": "Practice set",
};

/** The activity a journaled tool name belongs to (see ACTIVITY). */
export function activityLabel(label: string): string {
  return ACTIVITY[label] ?? label;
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
