/**
 * Preview stats — a testing-only override for everything the skins draw from.
 *
 * Seeing the whole of The Deep otherwise means practising for three hundred
 * hours: the editions, the depth of the water, the light in the den, every
 * ladder rung, the shop's locked and affordable states. This lets those be
 * dialled straight in.
 *
 * It overrides what is DISPLAYED and nothing else. No practice data is
 * written, nothing syncs to the account, and clearing it puts the real record
 * straight back — same contract as the older streak override, which it
 * generalises (that one is still what the classic home reads).
 *
 * The steps are the ladder's own thresholds rather than a smooth range: the
 * interesting values are exactly the ones where something changes, and a
 * linear slider makes the first hour — where four of the six editions live —
 * impossible to hit. The purse is the exception: it is also typed in exactly,
 * because "give me 350 glimmers" is a thing you want to be able to say.
 *
 * There are three switches, not one. `on` fakes the RECORD (hours, streak,
 * today); `walletOn` fakes only the GLIMMER purse; `starsOn` fakes only the
 * STAR purse. They are independent so the shop and the Hatchery can each be
 * tried out on a real player's account without faking the other two.
 */
import { create } from "zustand";
import { canStore } from "./canStore.ts";

const KEY = "tentacle.preview.v1";

/** Lifetime hours, stopping on every edition and hours rung. */
export const HOUR_STOPS = [0, 0.5, 1, 2, 3, 5, 10, 15, 25, 40, 50, 60, 100, 150, 200, 250, 500, 1000];
/** Streak days, stopping on every light rung. */
export const STREAK_STOPS = [0, 1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60, 80, 100, 150, 200, 260];
/** Today's minutes — the glow charge fills by 30. */
export const TODAY_STOPS = [0, 1, 5, 10, 15, 20, 30, 45, 60, 90, 120];
/** Glimmers on hand, either side of every accessory price. The purse is the
 *  one dial that is also typed in by hand, so these are a shortcut to the
 *  interesting amounts, not the range — see clampGlimmers for that. */
export const GLIMMER_STOPS = [0, 25, 30, 40, 50, 60, 70, 90, 120, 200, 400, 800];

/** An amount you may hold: whole glimmers, never negative, and capped far
 *  above the price of the whole shelf so a stray extra digit cannot wedge the
 *  field at a number nothing recognises. */
export function clampGlimmers(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(999_999, Math.round(n)));
}

/** Stars on hand, either side of a single draw, a ten, and the whole
 *  collection — the numbers a Hatchery run actually turns on. */
export const STAR_STOPS = [0, 1, 5, 10, 15, 20, 30, 39, 60];

/** Whole stars, never negative, capped well above the 39-part collection. */
export function clampStars(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(9_999, Math.round(n)));
}

export interface PreviewState {
  /** Off by default; the record dials below do nothing until this is on. */
  on: boolean;
  /**
   * The purse on its own, with the record left real.
   *
   * Buying is the one thing worth testing against a REAL player: you want the
   * shop exactly as they see it — their hours, their streak, their Inky — with
   * only the wallet dialled up. Tying the purse to the record override would
   * have meant faking three hundred hours to try on a hat.
   */
  walletOn: boolean;
  /** Stars on their own, with the record and the glimmer purse left real. It
   *  fakes what practice EARNED, never the balance, so won.length still comes
   *  off it (forcedStars) and it can never mint a draw. */
  starsOn: boolean;
  hours: number;
  streak: number;
  todayMin: number;
  glimmers: number;
  stars: number;
  set: (patch: Partial<Omit<PreviewState, "set" | "reset">>) => void;
  reset: () => void;
}

const DEFAULTS = { on: false, walletOn: false, starsOn: false, hours: 50, streak: 7, todayMin: 30, glimmers: 120, stars: 15 };

function load(): typeof DEFAULTS {
  if (!canStore()) return { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const p = JSON.parse(raw);
    const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
    return {
      on: p.on === true,
      walletOn: p.walletOn === true,
      starsOn: p.starsOn === true,
      hours: num(p.hours, DEFAULTS.hours),
      streak: num(p.streak, DEFAULTS.streak),
      todayMin: num(p.todayMin, DEFAULTS.todayMin),
      glimmers: clampGlimmers(num(p.glimmers, DEFAULTS.glimmers)),
      stars: clampStars(num(p.stars, DEFAULTS.stars)),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function save(s: typeof DEFAULTS): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* in-memory only */
  }
}

export const usePreviewStats = create<PreviewState>((set, get) => ({
  ...load(),
  set: (patch) => {
    const { set: _s, reset: _r, ...cur } = get();
    const next = { ...cur, ...patch };
    // typed in by hand, so it is made sane at the door rather than at every
    // screen that draws or spends from it
    next.glimmers = clampGlimmers(next.glimmers);
    next.stars = clampStars(next.stars);
    save(next);
    set(next);
  },
  reset: () => {
    save(DEFAULTS);
    set({ ...DEFAULTS });
  },
}));

/** The nearest index into a stop table — sliders move over stops, not values. */
export function stopIndex(stops: number[], value: number): number {
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i;
  }
  return best;
}
