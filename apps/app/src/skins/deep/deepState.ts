/**
 * The Deep's ceremony ledger — which honors have had their retrieval, and the
 * one-time story beats (the hatch, the first encounter).
 *
 * Adoption rule (Ken's #3): the first time The Deep runs, everything ALREADY
 * earned is marked collected — an existing player meets Inky grown, hoard
 * pre-placed, and gets the quiet first-encounter vignette instead of sixteen
 * queued ceremonies. Only rungs crossed AFTER adoption earn a retrieval.
 *
 * And adoption needs an ACCOUNT. Inky is the player's, not the device's: with
 * nobody signed in there is nothing to keep him in and nothing to sync him to,
 * so the home screen shows empty water instead (SkinHome) and the egg is handed
 * over — once, as its own small arrival — the moment the sign-up is done.
 *
 * Guarded localStorage, same pattern as the other stores (degrades in-memory)
 * — and mirrored to the account (see deepBackup / usePracticeSync), because a
 * ledger that only ever existed on one device made "once ever" mean "once per
 * phone": the second one re-adopted and hatched Inky all over again.
 */
import { useEffect, type CSSProperties } from "react";
import { create } from "zustand";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { dayKey } from "../../state/studioTime.ts";
import { addDays, STAR_BACKFILL_DAYS } from "./stars.ts";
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
import { useHeroStats } from "../useHeroStats.ts";
import { growthNotch, inkyStage, notchScale } from "./inkyStages.ts";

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
  /** The egg's arrival on the home screen has played (or was never owed —
   *  anyone who has already practised meets Inky hatched). */
  eggArrived: boolean;
  /**
   * The growth notch he has actually been SHOWN (index into inkyStages.GROWTH;
   * -1 = still an egg). His hours earn notches on their own; this one only
   * moves when the player pokes him and watches him grow, and it is what every
   * render reads for his size. Earned > shown is growth waiting to be
   * witnessed — that is what puts the cue over his head.
   *
   * `null` means a ledger that predates growth being a beat at all: there is no
   * honest answer to "what has he been shown", and guessing -1 would greet a
   * 200-hour player with eight queued growths. It is baselined to whatever they
   * have already earned on the next home render (see baselineGrowth).
   */
  grownTo: number | null;
  /**
   * The fortnight before the day this player first opened the Hatchery.
   *
   * Stars are earned from here forward. Without it the derivation is
   * retroactive over every remembered day and a two-year player opens the door
   * holding four hundred stars — enough to empty both banners before they have
   * practised once for them. Set ONCE, on the first mount of the door, and
   * merged with `earliest` like `adopted`: an earlier clock only ever pays
   * more, so the merge only adds.
   */
  hatcheryFrom: string | null;
}
type Persisted = DeepLedger;

export function emptyLedger(): DeepLedger {
  return {
    adopted: null,
    collected: [],
    hatchSeen: false,
    encounterSeen: false,
    eggArrived: false,
    grownTo: null,
    hatcheryFrom: null,
  };
}

function parse(raw: string | null): Persisted {
  const empty = emptyLedger();
  if (!raw) return empty;
  try {
    const p = JSON.parse(raw);
    const adopted = typeof p.adopted === "string" ? p.adopted : null;
    return {
      adopted,
      collected: Array.isArray(p.collected) ? p.collected.filter((x: unknown) => typeof x === "string") : [],
      hatchSeen: p.hatchSeen === true,
      encounterSeen: p.encounterSeen === true,
      // A ledger written before the arrival existed has no flag: if that player
      // was already adopted their egg is long since in the water (or hatched),
      // so it must not play at them now.
      eggArrived: p.eggArrived === undefined ? adopted != null : p.eggArrived === true,
      // Only a real number counts; anything else is "never recorded" and gets
      // baselined against the player's actual hours rather than replayed.
      grownTo: Number.isInteger(p.grownTo) ? (p.grownTo as number) : null,
      // Absent from a ledger written before the Hatchery kept a clock: this
      // player has never opened the door, so their stars start when they do.
      hatcheryFrom: typeof p.hatcheryFrom === "string" ? p.hatcheryFrom : null,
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
  /** The egg's arrival has played — never again on any device. */
  markEggArrived: () => void;
  /** Stamp the notch he has already been shown, for a ledger that never
   *  recorded one. Idempotent, and only ever writes when `grownTo` is null. */
  baselineGrowth: (stats: HeroStats) => void;
  /** The same, by notch — what the hook has in hand already. */
  baselineGrowthAt: (notch: number) => void;
  /** He has just been watched growing into `notch`. One-way: a stale device
   *  syncing back an older notch must never un-grow him. */
  witnessGrowth: (notch: number) => void;
  markCollected: (id: string) => void;
  markHatchSeen: () => void;
  markEncounterSeen: () => void;
  /** Start the star clock. Idempotent: only ever writes when it is null. */
  openHatchery: () => void;
  /** Replace the ledger with the account's merged one (usePracticeSync). */
  hydrate: (ledger: DeepLedger) => void;
}

export const useDeepState = create<DeepState>((set, get) => ({
  ...load(),
  ensureAdopted: (stats) => {
    if (get().adopted != null) return;
    // No account, no creature. Inky follows the PLAYER — his ledger, his look
    // and his hoard all ride on the account — so handing him to a device nobody
    // has signed into gives away a pet that the next sign-in can only inherit by
    // accident. Signed out The Deep shows empty water instead (SkinHome).
    const auth = useCommunityAuth.getState();
    if (auth.token == null) return;
    // Adoption is a once-ever, irreversible reading of "how far along is this
    // player" — so it must not run against a half-restored device: wait for the
    // account's backup to land (usePracticeSync is async, and practice time
    // arrives separately from runs). Guessing from whichever stats happen to be
    // loaded misclassifies a veteran as a newcomer and re-queues their whole
    // history as ceremonies.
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
      // Only a player who actually has an egg is owed its arrival — anyone
      // already past the first minute of practice meets him hatched.
      eggArrived: inkyStage(stats) !== "egg",
      // Adoption does not open the Hatchery; the door starts its own clock.
      hatcheryFrom: get().hatcheryFrom,
      // Same rule as `collected`: everything already earned is marked as
      // already seen. An existing player meets Inky at his full size, not with
      // a backlog of growths to poke out of him one at a time.
      grownTo: growthNotch(stats),
    };
    save(next);
    set(next);
  },
  markEggArrived: () =>
    set((s) => {
      if (s.eggArrived) return s;
      const next = { ...s, eggArrived: true };
      save(next);
      return { eggArrived: true };
    }),
  baselineGrowth: (stats) => get().baselineGrowthAt(growthNotch(stats)),
  baselineGrowthAt: (notch) =>
    set((s) => {
      if (s.grownTo != null) return s;
      const next = { ...s, grownTo: notch };
      save(next);
      return { grownTo: notch };
    }),
  witnessGrowth: (notch) =>
    set((s) => {
      if (s.grownTo != null && notch <= s.grownTo) return s;
      const next = { ...s, grownTo: notch };
      save(next);
      return { grownTo: notch };
    }),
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
  /**
   * Deliberately NOT gated on a complete restore, unlike ensureAdopted.
   *
   * Adoption is gated because it REPLAYS CEREMONIES keyed off a restored
   * record, so a half-restored device misreads a veteran as a newcomer and
   * queues sixteen vignettes. This clock has no dependency on the record at
   * all: its value is today minus a fortnight, which is identical on a fresh
   * device and a fully restored one. Gating it would mean a signed-out child
   * opens the door to a dead Hatchery. And because `hatcheryFrom == null`
   * implies `earnedStars === 0`, the door opening and the clock starting happen
   * in the same tick — the null state is never observable in the UI.
   */
  openHatchery: () =>
    set((s) => {
      if (s.hatcheryFrom != null) return {};
      const next = { ...s, hatcheryFrom: addDays(dayKey(), -STAR_BACKFILL_DAYS) };
      save(next);
      return { hatcheryFrom: next.hatcheryFrom };
    }),
  hydrate: (ledger) => {
    save(ledger);
    set(ledger);
  },
}));

accountScope.register({
  reload: () => useDeepState.setState(load()),
  // Signing in absorbs a device's anonymous ledger — unless this account
  // already has its own adopted ledger (another account's beats are never
  // merged). Nothing adopts signed-out any more, so this now only carries
  // forward a ledger left behind by a build that did.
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

/** How big he is, how big he has earned, and whether the difference is owed. */
export interface InkyGrowth {
  /** The size to DRAW him at — the notch he has actually been shown. */
  scale: number;
  /** The size the reveal grows him TO. Equal to `scale` when nothing is owed. */
  earnedScale: number;
  /** The notch waiting to be witnessed, or null when he is up to date. */
  dueNotch: number | null;
}

/**
 * His size, gated on having been SHOWN it.
 *
 * The hours earn notches whenever they earn them — asleep, mid-lesson, on
 * another device. Being shown is a beat the player triggers, so until they poke
 * him he keeps the size they last saw and wears a cue instead (InkyHero).
 *
 * Two things are deliberately NOT gated:
 *
 *  - The hatch. Egg → Inklet is a whole different body (and, since the shell is
 *    wider than the hatchling, a shrink) with a ceremony of its own; holding it
 *    behind a poke would strand an egg wearing a cue. It is stamped as seen the
 *    moment it happens so the FIRST real growth after it is properly gated.
 *  - A ledger with no record at all (`grownTo: null`) — an existing player, or
 *    a fresh device. Nobody is owed a backlog for time already served, so it is
 *    baselined to whatever they have earned and the gate starts from there.
 *
 * A reveal always catches him all the way up rather than stepping notch by
 * notch: the moment means "you grew", not "count the rungs", and a player back
 * from two weeks away should not have to poke four times to collect it.
 */
export function useInkyGrowth(stats: HeroStats): InkyGrowth {
  const earned = growthNotch(stats);
  const shown = useDeepState((s) => s.grownTo);

  useEffect(() => {
    const st = useDeepState.getState();
    if (st.grownTo == null) st.baselineGrowthAt(earned);
    // the hatch, banked so the next notch is the first one that has to be earned
    else if (st.grownTo < 0 && earned >= 0) st.witnessGrowth(0);
  }, [earned, shown]);

  if (shown == null || shown < 0 || earned <= 0) {
    return { scale: notchScale(earned), earnedScale: notchScale(earned), dueNotch: null };
  }
  const drawn = Math.min(shown, earned);
  return {
    scale: notchScale(drawn),
    earnedScale: notchScale(earned),
    dueNotch: earned > drawn ? earned : null,
  };
}

/**
 * His edition, as a CSS variable for an overlay portalled outside the home tree.
 *
 * The den, the ceremony and the Hatchery all mount on <body>, so none of them
 * inherits the growth ladder from the home screen — without this a two-hour
 * Inky and a three-hundred-hour one arrive at a reveal exactly the same size.
 *
 * It reads the size he has been SHOWN, not the one he has earned: a ceremony or
 * a pull must never be where a player first sees him bigger (see useInkyGrowth).
 *
 * Lives here rather than in Ceremony.tsx so the Hatchery can use it without
 * statically pulling three.js into its module graph.
 */
export function useInkyScaleVar(): CSSProperties {
  return { ["--inky-scale" as string]: useInkyGrowth(useHeroStats()).scale } as CSSProperties;
}
