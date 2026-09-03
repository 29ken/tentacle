/**
 * Studio layout setting — which shape the practice room takes.
 *
 * The first four shapes differed in ARRANGEMENT: stack the clock, or ring it,
 * or tile it, or log it. They were all the same page — a practice dashboard —
 * wearing different clothes, which is why none of them fixed anything for
 * anyone. The five after them are built around the reasons people fail to
 * practise, and each one deliberately hides what its player doesn't need:
 *
 *  - "coach"      — decision fatigue. One instruction, with the reason behind
 *                   it. For the evening where choosing is what kills the session.
 *  - "repertoire" — the room is your PIECES, not minutes and tools. For the
 *                   player who practises in order to play music.
 *  - "chain"      — a calendar you keep unbroken. Turning up beats intensity,
 *                   so five honest minutes lights the square exactly like an hour.
 *  - "journey"    — the long view, in months. The antidote to "I'm not
 *                   improving", answered with evidence rather than cheerleading.
 *  - "quiet"      — no clock, no score, no streak, anywhere. For the player
 *                   whom measurement makes worse.
 *
 * Guarded localStorage, same pattern as useHomeLayout (degrades to in-memory).
 */
import { create } from "zustand";
import { canStore } from "./canStore.ts";

export type StudioLayout =
  | "classic"
  | "focus"
  | "dashboard"
  | "journal"
  | "coach"
  | "repertoire"
  | "chain"
  | "journey"
  | "quiet";

export interface StudioLayoutMeta {
  id: StudioLayout;
  /** Display name — a proper noun, untranslated, exactly like a skin's. */
  name: string;
  /** Why you'd pick this one. Phrased as the need, not the furniture: the
   *  picker's job is to help someone recognise themselves, not to list widgets. */
  blurb: string;
}

/**
 * The rooms, ordered so the picker reads from "show me everything" down to
 * "show me nothing". Names and blurbs live here rather than in i18n for the
 * same reason a skin's do (see skins/index.ts SKINS): they're a small curated
 * registry, and nine × two hand-checked strings beat nine × two × nine
 * machine-translated ones.
 */
export const STUDIO_LAYOUT_META: StudioLayoutMeta[] = [
  {
    id: "classic",
    name: "Classic",
    blurb: "Everything at once — clock, tools and today's set, stacked in the order you meet them.",
  },
  {
    id: "dashboard",
    name: "Dashboard",
    blurb: "A panel of tiles: the week's chart, and what your focus score is actually made of.",
  },
  {
    id: "journal",
    name: "Journal",
    blurb: "The session as it happens, logged in order, with the tools on a dock.",
  },
  {
    id: "coach",
    name: "Coach",
    blurb: "Tells you the one thing to do next, and why. For the evenings when deciding is the hard part.",
  },
  {
    id: "repertoire",
    name: "Repertoire",
    blurb: "Your pieces are the room. For when you practise in order to play music, not to log minutes.",
  },
  {
    id: "chain",
    name: "Chain",
    blurb: "A calendar you keep unbroken. Five honest minutes counts — turning up is the habit.",
  },
  {
    id: "journey",
    name: "Journey",
    blurb: "How far you've come, measured in months. For when it feels like nothing is improving.",
  },
  {
    id: "focus",
    name: "Focus",
    blurb: "One dial and one step, with the tools folded into a drawer until you ask for them.",
  },
  {
    id: "quiet",
    name: "Quiet",
    blurb: "No clock, no score, no streak, anywhere. For when being measured is what stops you playing.",
  },
];

export const STUDIO_LAYOUTS: StudioLayout[] = STUDIO_LAYOUT_META.map((m) => m.id);

const KEY = "tentacle.studiolayout";

function isLayout(v: string | null): v is StudioLayout {
  return v != null && (STUDIO_LAYOUTS as string[]).includes(v);
}

function load(): StudioLayout {
  if (!canStore()) return "classic";
  try {
    const v = localStorage.getItem(KEY);
    return isLayout(v) ? v : "classic";
  } catch {
    return "classic";
  }
}

interface StudioLayoutState {
  layout: StudioLayout;
  setLayout: (l: StudioLayout) => void;
}

export const useStudioLayout = create<StudioLayoutState>((set) => ({
  layout: load(),
  setLayout: (layout) => {
    try {
      if (canStore()) localStorage.setItem(KEY, layout);
    } catch {
      /* stay in-memory */
    }
    set({ layout });
  },
}));
