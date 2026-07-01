/**
 * Guided tour — the first-run walkthrough of the app.
 *
 * A spotlight overlay hits only the essentials — what the app is, the play-along
 * core loop, and where to find pieces — then points the player at Sound Check and
 * lets them explore the rest themselves. (An exhaustive walk of every tab is the
 * kind of front-loaded tour people skip; this is deliberately four steps.) Shown
 * once on first launch (persisted flag, same recipe as Sound Check's) and
 * replayable any time from Settings → Help → App tour.
 *
 * This file is the pure half (step definitions, spotlight padding, card
 * placement, the seen flag) so it's unit-testable; the overlay component
 * lives in tour/Tour.tsx.
 */

export interface TourStep {
  id: string;
  /** Matches a [data-tour=...] element (home screen or bottom nav); null = no spotlight (centered card). */
  target: string | null;
  title: string;
  body: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Welcome to Tentacle.",
    body: "Karaoke for strings — play along and get graded note by note. A quick look at the essentials; the rest is yours to explore.",
  },
  {
    id: "karaoke",
    target: "nav-karaoke",
    title: "Play along",
    body: "The heart of it: bring your own sheet music or find a piece, then play with a count-in and a cursor that follows you — graded note by note. The tuner, metronome and practice drills are a tap away on Home.",
  },
  {
    id: "library",
    target: "nav-library",
    title: "Find a piece",
    body: "Search hundreds of thousands of ready-to-play scores, open one, and start a play-along straight from it.",
  },
  {
    id: "done",
    target: null,
    title: "One thing first",
    body: "Run the 60-second Sound Check (Settings → Practice) so grading can trust your mic — then dive in. Community, your profile and Settings are there whenever you want them.",
  },
];

/* --- Seen flag (guarded localStorage, mirrors Sound Check's onboarded flag) --- */

const SEEN_KEY = "tentacle.tour.v1";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

export function isTourSeen(): boolean {
  if (!canStore()) return true; // can't persist → don't replay every launch
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

export function markTourSeen(): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* ignore */
  }
}

/* --- Geometry (pure, viewport-relative px) --- */

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** The spotlight: the target's rect grown by `pad` px, clamped to the viewport. */
export function spotlightBox(target: Box, pad: number, viewport: Size): Box {
  const top = Math.max(0, target.top - pad);
  const left = Math.max(0, target.left - pad);
  const right = Math.min(viewport.width, target.left + target.width + pad);
  const bottom = Math.min(viewport.height, target.top + target.height + pad);
  return {
    top: Math.round(top),
    left: Math.round(left),
    width: Math.round(Math.max(0, right - left)),
    height: Math.round(Math.max(0, bottom - top)),
  };
}

/**
 * Where the explainer card goes: centered when there's no spotlight; otherwise
 * below the spotlight when it fits, above it when not, horizontally centered
 * on the spotlight and clamped to the viewport margins.
 */
export function placeCard(
  spot: Box | null,
  card: Size,
  viewport: Size,
  margin = 16,
  gap = 12,
): { top: number; left: number } {
  if (!spot) {
    return {
      top: Math.round(Math.max(margin, (viewport.height - card.height) / 2)),
      left: Math.round(Math.max(margin, (viewport.width - card.width) / 2)),
    };
  }
  const below = spot.top + spot.height + gap;
  const fitsBelow = below + card.height <= viewport.height - margin;
  const top = fitsBelow ? below : Math.max(margin, spot.top - gap - card.height);
  const centered = spot.left + spot.width / 2 - card.width / 2;
  const maxLeft = Math.max(margin, viewport.width - margin - card.width);
  const left = Math.min(Math.max(margin, centered), maxLeft);
  return { top: Math.round(top), left: Math.round(left) };
}
