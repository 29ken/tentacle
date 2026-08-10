/**
 * The Deep's ceremony ledger — which honors have had their retrieval, and the
 * one-time story beats (the hatch, the first encounter).
 *
 * Adoption rule (Ken's #3): the first time The Deep runs, everything ALREADY
 * earned is marked collected — an existing player meets Inky grown, hoard
 * pre-placed, and gets the quiet first-encounter vignette instead of sixteen
 * queued ceremonies. Only rungs crossed AFTER adoption earn a retrieval.
 *
 * Guarded localStorage, same pattern as the other stores (degrades in-memory)
 * — and mirrored to the account (see deepBackup / usePracticeSync), because a
 * ledger that only ever existed on one device made "once ever" mean "once per
 * phone": the second one re-adopted and hatched Inky all over again.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { localStateIsComplete } from "../../state/syncStatus.ts";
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

export interface DeepLedger {
  /** ISO date The Deep first ran for this player. */
  adopted: string | null;
  /** Milestone ids whose ceremony has played (or was backfilled at adoption). */
  collected: string[];
  /** One-time beats. */
  hatchSeen: boolean;
  encounterSeen: boolean;
}
type Persisted = DeepLedger;

export function emptyLedger(): DeepLedger {
  return { adopted: null, collected: [], hatchSeen: false, encounterSeen: false };
}

function parse(raw: string | null): Persisted {
  const empty = emptyLedger();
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
  /** Replace the ledger with the account's merged one (usePracticeSync). */
  hydrate: (ledger: DeepLedger) => void;
}

export const useDeepState = create<DeepState>((set, get) => ({
  ...load(),
  ensureAdopted: (stats) => {
    if (get().adopted != null) return;
    // Adoption is a once-ever, irreversible reading of "how far along is this
    // player" — so it must not run against a half-restored device. Signed in,
    // wait for the account's backup to land (usePracticeSync is async, and
    // practice time arrives separately from runs); guessing from whichever
    // stats happen to be loaded misclassifies a veteran as a newcomer and
    // re-queues their whole history as ceremonies. Signed out, local storage IS
    // the truth, so there is nothing to wait for.
    const auth = useCommunityAuth.getState();
    if (!localStateIsComplete(auth.token)) return;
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
  hydrate: (ledger) => {
    save(ledger);
    set(ledger);
  },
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
