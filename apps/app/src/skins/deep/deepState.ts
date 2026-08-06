/**
 * The Deep's ceremony ledger — which honors have had their retrieval, and the
 * one-time story beats (the hatch, the first encounter).
 *
 * Adoption rule (Ken's #3): the first time The Deep runs, everything ALREADY
 * earned is marked collected — an existing player meets Inky grown, hoard
 * pre-placed, and gets the quiet first-encounter vignette instead of sixteen
 * queued ceremonies. Only rungs crossed AFTER adoption earn a retrieval.
 *
 * Guarded localStorage, same pattern as the other stores (degrades in-memory).
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";
import {
  HOUR_MILESTONES,
  MILESTONES,
  STREAK_MILESTONES,
  isEarned,
  type HeroStats,
  type Milestone,
} from "../milestones.ts";

// Base key — suffixed per signed-in account (accountScope), and listed in
// SCOPED_BASES so sign-out purges it: the ledger must not leak across accounts.
const KEY = "tentacle.deep.v1";

interface Persisted {
  /** ISO date The Deep first ran for this player. */
  adopted: string | null;
  /** Milestone ids whose ceremony has played (or was backfilled at adoption). */
  collected: string[];
  /** One-time beats. */
  hatchSeen: boolean;
  encounterSeen: boolean;
}

function parse(raw: string | null): Persisted {
  const empty: Persisted = { adopted: null, collected: [], hatchSeen: false, encounterSeen: false };
  if (!raw) return empty;
  try {
    const p = JSON.parse(raw);
    return {
      adopted: typeof p.adopted === "string" ? p.adopted : null,
      collected: Array.isArray(p.collected) ? p.collected.filter((x: unknown) => typeof x === "string") : [],
      hatchSeen: p.hatchSeen === true,
      encounterSeen: p.encounterSeen === true,
    };
  } catch {
    return empty;
  }
}

function load(): Persisted {
  if (!canStore()) return parse(null);
  try {
    return parse(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return parse(null);
  }
}

function save(p: Persisted): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(p));
  } catch {
    /* in-memory only */
  }
}

interface DeepState extends Persisted {
  /** Idempotent — first call stamps adoption and backfills collected. */
  ensureAdopted: (stats: HeroStats) => void;
  markCollected: (id: string) => void;
  markHatchSeen: () => void;
  markEncounterSeen: () => void;
}

export const useDeepState = create<DeepState>((set, get) => ({
  ...load(),
  ensureAdopted: (stats) => {
    if (get().adopted != null) return;
    // Signed in with EMPTY stats = the account restore may still be in flight
    // (usePracticeSync is async) — stamping adoption now would misclassify a
    // returning player as brand-new and queue their whole history as one giant
    // ceremony run. Wait until real data lands (or they actually practice).
    // Signed out, local storage IS the truth, so zero really means new.
    const auth = useCommunityAuth.getState();
    const signedIn = auth.token != null && auth.user != null;
    const hasData = stats.lifetimeMin > 0 || stats.runCount > 0 || stats.bestStreak > 0;
    if (signedIn && !hasData) return;
    const collected = MILESTONES.filter((m) => isEarned(m, stats)).map((m) => m.id);
    // Veterans (real history) skip the hatch and owe the first encounter; a
    // newcomer — even one who squeezed in a first take before adoption ran —
    // still gets the egg-to-Inklet story.
    const veteran = stats.lifetimeMin >= 60 || stats.runCount >= 3 || stats.bestStreak >= 3;
    const next: Persisted = {
      adopted: new Date().toISOString(),
      collected,
      hatchSeen: veteran,
      encounterSeen: !veteran,
    };
    save(next);
    set(next);
  },
  markCollected: (id) =>
    set((s) => {
      if (s.collected.includes(id)) return s;
      const next = { ...s, collected: [...s.collected, id] };
      save(next);
      return { collected: next.collected };
    }),
  markHatchSeen: () =>
    set((s) => {
      const next = { ...s, hatchSeen: true };
      save(next);
      return { hatchSeen: true };
    }),
  markEncounterSeen: () =>
    set((s) => {
      const next = { ...s, encounterSeen: true };
      save(next);
      return { encounterSeen: true };
    }),
}));

accountScope.register({
  reload: () => useDeepState.setState(load()),
  // Signing in absorbs the device's anonymous ledger — the adoption/collected
  // earned signed-out belong to whoever signs in — unless this account already
  // has its own adopted ledger (another account's beats are never merged).
  absorbAnon: (readAnon) => {
    if (useDeepState.getState().adopted != null) return;
    const anon = parse(readAnon(KEY));
    if (anon.adopted == null) return;
    save(anon);
    useDeepState.setState(anon);
  },
});

/** How deep into its own ladder a milestone sits (0-based) — the cross-ladder
 *  rarity measure (raw thresholds mix hours with days, so they can't compare). */
function ladderRank(m: Milestone): number {
  const ladder = m.axis === "hours" ? HOUR_MILESTONES : STREAK_MILESTONES;
  return ladder.findIndex((x) => x.id === m.id);
}

/** Earned but not yet retrieved — rarest first (it gets the full ceremony;
 *  the rest play abbreviated, lowest rung first). */
export function pendingCeremonies(stats: HeroStats, collected: string[]): Milestone[] {
  const due = MILESTONES.filter((m) => isEarned(m, stats) && !collected.includes(m.id));
  if (due.length === 0) return [];
  const ranked = [...due].sort((a, b) => ladderRank(a) - ladderRank(b));
  const rarest = ranked[ranked.length - 1];
  return [rarest, ...ranked.filter((m) => m.id !== rarest.id)];
}
