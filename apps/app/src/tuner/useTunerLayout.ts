/**
 * Which tuner a player gets: the guided one, or the meter.
 *
 * Two audiences want opposite things from the same screen. A beginner needs to
 * be told which peg and which way; someone who has tuned a violin for ten years
 * wants a needle and no chatter. Picking one and making the other put up with it
 * is the wrong trade in both directions.
 *
 * So: the FIRST time it's opened, the app guesses from what it knows about the
 * player. After that their own choice wins, forever. It can be wrong at most
 * once, and correcting it takes one tap on the screen they're already looking
 * at — no settings trip, and nothing new on any other screen.
 */
import { create } from "zustand";
import { canStore } from "../state/canStore.ts";
import { loadSkillLevel } from "../state/useSkillLevel.ts";

export type TunerLayout = "guided" | "meter";

const KEY = "tentacle.tuner.layout";

/**
 * The opening guess, used only until the player expresses a preference.
 *
 * Anyone on the foundation ladder is by definition in their first weeks, so they
 * get the guided one whatever their stated level. Otherwise a declared beginner
 * gets guided and everyone else gets the meter — including a player who never
 * picked a level, since someone who skipped that question is far more likely to
 * be an adult who knows what a tuner is than an eleven-year-old.
 */
export function defaultLayout(opts: { onFoundationLadder: boolean }): TunerLayout {
  if (opts.onFoundationLadder) return "guided";
  return loadSkillLevel() === "beginner" ? "guided" : "meter";
}

function load(): TunerLayout | null {
  if (!canStore()) return null;
  try {
    const v = localStorage.getItem(KEY);
    return v === "guided" || v === "meter" ? v : null;
  } catch {
    return null;
  }
}

interface TunerLayoutState {
  /** null until the player has chosen — the caller falls back to defaultLayout. */
  chosen: TunerLayout | null;
  choose: (layout: TunerLayout) => void;
}

export const useTunerLayout = create<TunerLayoutState>((set) => ({
  chosen: load(),
  choose: (layout) => {
    if (canStore()) {
      try {
        localStorage.setItem(KEY, layout);
      } catch {
        /* private mode — the choice holds for this session */
      }
    }
    set({ chosen: layout });
  },
}));
