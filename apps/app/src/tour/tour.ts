/**
 * Guided tour — the first-run walkthrough of the app.
 *
 * A spotlight overlay steps across the home screen: every section card, the
 * quests widget strip, and the Settings gear, each with one line on what it
 * does. Shown once on first launch (persisted flag, same recipe as Sound
 * Check's) and replayable any time from Settings → Help → App tour.
 *
 * This file is the pure half (step definitions, spotlight padding, card
 * placement, the seen flag) so it's unit-testable; the overlay component
 * lives in tour/Tour.tsx.
 */

export interface TourStep {
  id: string;
  /** Matches a [data-tour=...] element on the home screen; null = no spotlight (centered card). */
  target: string | null;
  title: string;
  body: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Welcome to Tentacle.",
    body: "Karaoke for strings: play along, get graded note by note, and watch yourself improve. Here's a quick look around — skip any time.",
  },
  {
    id: "widgets",
    target: "widgets",
    title: "Your daily streak",
    body: "Your streak and today's quest count, always at a glance — these widgets update as you practise.",
  },
  {
    id: "tuner",
    target: "tuner",
    title: "Tuner",
    body: "Up here: cents-accurate live tuning. Pick your A reference (438–443 Hz) and watch the needle settle as you play.",
  },
  {
    id: "metronome",
    target: "metronome",
    title: "Metronome",
    body: "And a plain metronome — tap or dial in a tempo, pick your time signature, and keep time while you practise.",
  },
  {
    id: "scales",
    target: "card-scales",
    title: "Scales",
    body: "The daily ritual: any root, any mode, with the notation in front and every note graded live as you play.",
  },
  {
    id: "score",
    target: "card-score",
    title: "Score",
    body: "The heart of the app. Play a piece live with a count-in and a cursor that follows you, or upload a recording for a note-by-note report drawn on the sheet.",
  },
  {
    id: "pro",
    target: "card-pro",
    title: "Pro",
    body: "Study the masters: compare your take against a professional recording of the same piece.",
  },
  {
    id: "library",
    target: "card-library",
    title: "Library",
    body: "Search ~250,000 ready-to-play scores, open one, and start a play-along straight from it.",
  },
  {
    id: "quests",
    target: "card-quests",
    title: "Quests",
    body: "Daily quests, XP levels, achievements and a badge wall — Duolingo-style goals that keep practice a habit. Complete today's three to extend your streak.",
  },
  {
    id: "history",
    target: "card-history",
    title: "History",
    body: "Every completed run is saved on this device — watch your score trend up, piece by piece.",
  },
  {
    id: "community",
    target: "card-community",
    title: "Community",
    body: "Follow friends, share a graded run, and cheer each other on. Your practice stays private unless you share it.",
  },
  {
    id: "import",
    target: "card-omr",
    title: "Import",
    body: "Got paper sheet music? Turn a photo or PDF into a playable score and bring it to the Score section.",
  },
  {
    id: "settings",
    target: "settings",
    title: "Settings",
    body: "Theme, the 60-second Sound Check, and your practice server live behind the gear — and you can replay this tour from there too.",
  },
  {
    id: "done",
    target: null,
    title: "That's the tour!",
    body: "Tip: run Sound Check first (Settings → Practice) so grading can trust your mic. Have fun!",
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
