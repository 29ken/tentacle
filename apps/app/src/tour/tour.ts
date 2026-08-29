import { canStore } from "../state/canStore.ts";
/**
 * Guided tour — the first-run walkthrough of the app.
 *
 * Every step points at the thing it is talking about. That is the whole design
 * rule here, and it is worth stating because the tour used to break it: it
 * described the play-along loop while circling the *nav button*, and named the
 * tuner, metronome, Sound Check, Community and the profile in prose while
 * spotlighting nothing at all. A step whose words and ring disagree is worse
 * than no step, so each one below owns a single feature and a single anchor.
 *
 * Steps whose anchor isn't on screen are dropped before the tour starts (see
 * `visibleSteps`) rather than falling back to a full-screen dim — several home
 * sections render nothing until there's data, and a first-run user has none of
 * it. That also keeps the tour honest if the home anchors land in a separate
 * merge: unknown anchor → the step quietly disappears.
 *
 * This file is the pure half (step definitions, filtering, spotlight geometry,
 * the seen flag) so it's unit-testable; the overlay lives in tour/Tour.tsx.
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
    body: "Karaoke for strings: you play, and every note is graded as you go. Here's a quick look at what's where — about a minute.",
  },
  {
    id: "play",
    target: "play",
    title: "Start here",
    body: "The heart of it. Tap to pick a piece and play along — you get a count-in, a cursor that follows you, and a note-by-note score at the end.",
  },
  {
    id: "library",
    target: "nav-library",
    title: "Find a piece",
    body: "Hundreds of thousands of ready-to-play scores. Open one and start a play-along straight from it — or bring your own sheet music.",
  },
  {
    id: "tuner",
    target: "tuner",
    title: "Tune up",
    body: "A tuner, always one tap away. Worth a few seconds before you play — grading listens to your pitch, so an out-of-tune string costs you marks.",
  },
  {
    id: "metronome",
    target: "metronome",
    title: "Keep time",
    body: "The metronome. Set a tempo and practise against a steady beat — your timing is graded too, not just the notes.",
  },
  {
    id: "widgets",
    target: "widgets",
    title: "Your progress",
    body: "Your streak, XP and quests live here. Tap through for badges and daily goals — practising on consecutive days keeps the streak alive.",
  },
  {
    id: "community",
    target: "nav-community",
    title: "Your class and your friends",
    body: "Join your teacher's class to get assignments and turn in homework, and see how your friends' practice week is going.",
  },
  {
    id: "account",
    target: "nav-account",
    title: "Your profile",
    body: "Your history, skills and stats — every graded run you've played, and where you're improving.",
  },
  {
    id: "settings",
    target: "settings",
    title: "One thing before you play",
    body: "In Settings, run the 60-second Sound Check so grading can trust your mic. You can replay this tour from here any time, too.",
  },
];

/**
 * The steps to actually show, in order: a step keeps its place only if its
 * anchor is on screen. `exists` is the DOM lookup (injected so this stays pure).
 * Target-less steps always survive — they make no claim about the screen.
 */
export function visibleSteps(steps: TourStep[], exists: (target: string) => boolean): TourStep[] {
  return steps.filter((s) => s.target === null || exists(s.target));
}

/**
 * Whether a `visibleSteps` result can be trusted, i.e. whether the screen the
 * tour describes has actually rendered yet.
 *
 * "No anchors found" is ambiguous: it means either *this screen genuinely has
 * none of them* or *the screen has not mounted yet*. That ambiguity shipped a
 * one-step tour — replaying from Settings swaps the pushed view back to Home
 * and opens the tour in the same React commit, so at that instant not one
 * `[data-tour]` element is in the document and every anchored step got dropped.
 *
 * So: a resolved list counts as ready only once at least one anchored step
 * survived. The caller retries until then (and gives up after a timeout, which
 * degrades to the old behaviour rather than hanging).
 */
export function anchorsResolved(resolved: TourStep[]): boolean {
  return resolved.some((s) => s.target !== null);
}

/* --- Seen flag (guarded localStorage, mirrors Sound Check's onboarded flag) --- */

const SEEN_KEY = "tentacle.tour.v1";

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
 * The spotlight's corner radius, matched to the target's own.
 *
 * The ring used to be a fixed small rounded rect, which drew a squarish box
 * around the circular header buttons (tuner, metronome, Settings) and cut the
 * corners of the big rounded hero. So: read the target's computed radius and
 * grow it by the same `pad` the box grew by, which keeps the ring concentric.
 * A target already rounder than half its short side is a pill or a circle —
 * clamp those to a pill radius so they stay one.
 *
 * `css` is a computed `border-radius` (px or %); anything unparseable returns
 * null, meaning "leave the stylesheet's default alone".
 */
export function spotRadius(css: string, pad: number, target: Size): string | null {
  const short = Math.min(target.width, target.height);
  const pill = short / 2;
  let r: number;
  if (css.endsWith("%")) {
    const pct = Number.parseFloat(css);
    if (!Number.isFinite(pct)) return null;
    r = (pct / 100) * short;
  } else if (css.endsWith("px")) {
    const px = Number.parseFloat(css);
    if (!Number.isFinite(px)) return null;
    r = px;
  } else {
    return null;
  }
  if (r <= 0) return "0px";
  // Already a pill/circle (rounded to its own half-height) → keep it one.
  if (r >= pill - 0.5) return `${Math.round(pill + pad)}px`;
  return `${Math.round(r + pad)}px`;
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
