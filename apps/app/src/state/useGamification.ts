/**
 * Persisted gamification store + the sync engine that drives it.
 *
 * One store holds the motivation loop's durable facts: lifetime XP, which
 * daily quests already paid, achievement unlock dates, lifetime totals and the
 * best-streak high-water mark. `sync(runs)` is the only writer — App mounts
 * useGamificationEngine() once, so every newly recorded run (from any section)
 * pays XP, advances quests and unlocks badges no matter which tab is open.
 *
 * Guarded localStorage (degrades to in-memory), same pattern as useHistory.
 * Deliberately separate from history: clearing practice history keeps your
 * trophies — earned is earned.
 */
import { track } from "../analytics/track.ts";
import { useEffect } from "react";
import { create } from "zustand";
import { accountScope, scopedKey } from "./accountScope.ts";
import { PRACTICE_CHANNEL, useLocalStateComplete, useSyncStatus } from "./syncStatus.ts";
import {
  dayOf,
  monthOf,
  restoreOffer,
  streakDays,
  type PieceBestsMap,
  type PracticeRun,
  type RestoreOffer,
} from "./history.ts";
import {
  applyRunToTotals,
  emptyTotals,
  mergeTotals,
  newlyUnlocked,
  ACHIEVEMENTS,
  type LifetimeTotals,
  type Tier,
} from "./achievements.ts";
import { dailyQuests, levelFromXp, questProgress, runXp, type Glyph } from "./quests.ts";
import { buildWidgetSnapshot, publishWidgetSnapshot } from "./widgetBridge.ts";
import { useHistory } from "./useHistory.ts";
import { usePieceBests } from "./usePieceBests.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useStudioSession } from "./useStudioSession.ts";
import { canStore } from "./canStore.ts";

const KEY = "tentacle.gamify.v1";
const MAX_AWARD_KEYS = 100; // only today's keys are ever re-checked
const MAX_FREEZES = 3; // most streak-freezes you can bank
const MONTHLY_FREEZE = 1; // free freezes granted each new month
const MAX_FROZEN_DAYS = 60; // bounded history of protected days

export interface Celebration {
  kind: "quest" | "badge" | "streak" | "level";
  title: string;
  detail: string;
  xp?: number;
  /** For badge toasts: the earned badge's glyph + tier, so the toast shows the
   *  actual medal rather than a generic one. (Transient — never persisted.) */
  glyph?: Glyph;
  tier?: Tier;
}

export interface Persisted {
  xp: number;
  awarded: string[]; // quest award keys ("YYYY-MM-DD:quest-id")
  /**
   * Daily quests cleared, ever — what the purse is paid on (QUEST_GLIMMERS).
   *
   * A COUNT rather than a derivation over `awarded`, because that list is
   * capped at the last hundred keys: deriving from it would quietly un-earn a
   * player's oldest quests as the cap rolled, and a purse must never shrink.
   * Monotonic and merged with a max, exactly like `xp` and `bestStreak`.
   */
  questsDone: number;
  unlocked: Record<string, string>; // achievement id → ISO unlock date
  totals: LifetimeTotals;
  bestStreak: number;
  lastSync: string; // ISO date of the newest run already counted
  /** Streak-freezes on hand (rest days you can bank). */
  freezes: number;
  /**
   * ISO instant of the last restore paid from this wallet. Unlike XP the wallet
   * is not monotonic — a restore SPENDS from it — so two copies cannot be merged
   * by taking the larger (see mergeWallet). "" when nothing has been spent, or on
   * a snapshot written before the stamp existed.
   */
  freezesSpentAt: string;
  /** YYYY-MM of the last monthly freeze grant (so it grants once per month). */
  freezeMonth: string;
  /** YYYY-MM-DD days a freeze has protected (bounded, newest first). */
  frozenDays: string[];
  /** Last practiced day of a streak the player declined to buy back, so "let it
   *  go" sticks. "" when there's no standing refusal. */
  declinedRestore: string;
}

function emptyPersisted(): Persisted {
  return {
    xp: 0,
    awarded: [],
    questsDone: 0,
    unlocked: {},
    totals: emptyTotals(),
    bestStreak: 0,
    lastSync: "",
    freezes: 0,
    freezesSpentAt: "",
    freezeMonth: "",
    frozenDays: [],
    declinedRestore: "",
  };
}

/**
 * Reconcile the freeze wallet of two copies.
 *
 * The wallet is a balance that goes DOWN when a streak is bought back, so "the
 * larger wins" is wrong for it: a second device still holding the pre-spend
 * balance put the spent freezes straight back on the next merge — and the
 * protected days union in regardless, so the player kept both the restore and
 * the freezes it cost, every month, on any two devices. So the copy that SPENT
 * most recently is taken as the balance, and the other is read as a stale
 * picture of it, corrected by the two things it can prove the balance missed:
 *
 *   • restores it made that the balance never saw — each protected day in its
 *     list and not in the balance's cost one freeze (two devices both buying a
 *     streak back before either synced);
 *   • the monthly grant, which lands on whichever device syncs first in a new
 *     month: a `freezeMonth` ahead of the balance's is proof of one such grant.
 *     Only the one is added back — it is the only one known for certain — so a
 *     skipped month in between stays skipped: never doubled, at worst one short.
 *
 * The grant deliberately does NOT stamp the wallet. A stale copy that draws the
 * month's freeze is still stale, and the cap can swallow the grant on it: 3 on
 * a copy that never saw the spend stays 3, and taking that as the balance would
 * refund the spend all over again.
 *
 * Two copies neither of which has ever spent merge the way they always did, so
 * an upgrade changes nothing until a streak is next bought back.
 *
 * The choice of "late" must not depend on which copy is `a`: a merge runs on both
 * devices, each with itself as `a`, and the server carries the result back and
 * forth between them. Two copies stamped by the SAME spend (the stamp is copied on
 * every merge, so both then hold that restore and its days) can still differ by
 * the grants each drew afterwards — an iPad that drew February's and a phone that
 * skipped February and drew March's. Reading whichever was local as the balance
 * gave 2 on one device and 3 on the other, and every sync flipped the backup
 * between them, for ever. So on an equal stamp the copy with the EARLIER grant
 * month is the balance and the other's month proves the one grant it missed,
 * which is also the only reading that credits both months; on an equal month
 * the larger balance has drawn more of the same grants. Either way the result
 * is the same whichever device asks, so the sync settles.
 */
function mergeWallet(a: Persisted, b: Persisted): number {
  if (!a.freezesSpentAt && !b.freezesSpentAt) return Math.max(a.freezes, b.freezes);
  const [late, early] = spentLater(a, b) ? [a, b] : [b, a];
  const seen = new Set(late.frozenDays);
  const unseenSpends = early.frozenDays.filter((d) => !seen.has(d)).length;
  const missedGrant = early.freezeMonth > late.freezeMonth ? MONTHLY_FREEZE : 0;
  return Math.max(0, Math.min(MAX_FREEZES, late.freezes - unseenSpends + missedGrant));
}

/** Whether `a` is the wallet to read as the balance (see mergeWallet). A strict
 *  total order on the fields the merge reads, so that swapping the copies swaps
 *  the answer — and two copies it cannot tell apart give the same result either
 *  way round. */
function spentLater(a: Persisted, b: Persisted): boolean {
  if (a.freezesSpentAt !== b.freezesSpentAt) return a.freezesSpentAt > b.freezesSpentAt;
  if (a.freezeMonth !== b.freezeMonth) return a.freezeMonth < b.freezeMonth;
  return a.freezes >= b.freezes;
}

/**
 * Reconcile two gamification snapshots (the device and the account backup) on
 * sign-in. XP and the lifetime counters are monotonic, so the larger wins;
 * unlocked badges union keeping the earliest unlock date; the protected days
 * union and the freeze wallet follows whichever copy moved last (mergeWallet).
 *
 * "The larger wins" reads each copy as a picture of the same total, which holds
 * whenever one side last synced from the other. Two copies that both accrued
 * since they last met (a school iPad off the network and the phone at home)
 * keep only the busier one's count — the same trade addXp documents for a
 * potion. The one bucket known to be an addition rather than a picture, the
 * anonymous one, is taken in by absorbPersisted instead, which sums.
 */
export function mergePersisted(a: Persisted, b: Persisted): Persisted {
  const unlocked: Record<string, string> = { ...a.unlocked };
  for (const [id, date] of Object.entries(b.unlocked)) {
    if (!unlocked[id] || date < unlocked[id]) unlocked[id] = date;
  }
  return {
    xp: Math.max(a.xp, b.xp),
    awarded: [...new Set([...a.awarded, ...b.awarded])].sort().slice(-MAX_AWARD_KEYS),
    questsDone: Math.max(a.questsDone, b.questsDone),
    unlocked,
    totals: mergeTotals(a.totals, b.totals),
    bestStreak: Math.max(a.bestStreak, b.bestStreak),
    lastSync: a.lastSync > b.lastSync ? a.lastSync : b.lastSync,
    freezes: mergeWallet(a, b),
    freezesSpentAt: a.freezesSpentAt > b.freezesSpentAt ? a.freezesSpentAt : b.freezesSpentAt,
    freezeMonth: a.freezeMonth > b.freezeMonth ? a.freezeMonth : b.freezeMonth,
    frozenDays: [...new Set([...a.frozenDays, ...b.frozenDays])]
      .sort((x, y) => (x < y ? 1 : -1))
      .slice(0, MAX_FROZEN_DAYS),
    // The later refusal wins: declining on the newer device is the more recent
    // answer, and an older anchor can only re-open a streak that's long gone.
    declinedRestore: a.declinedRestore > b.declinedRestore ? a.declinedRestore : b.declinedRestore,
  };
}

/**
 * Take the anonymous bucket into the account on sign-in.
 *
 * mergePersisted reconciles two copies of the SAME player's progress — the device
 * and the account backup — where the larger counter is the more complete picture
 * of one thing. The anonymous bucket is not another copy: it is practice done
 * signed out on this device, after the last sign-out cleared the bare keys, so
 * nothing in it can be in the account already. Its XP, its cleared quests (which
 * the purse is paid on) and its run counts are additions, and "the larger wins"
 * threw the smaller side away: an account with 900 XP that took in a signed-out
 * afternoon's 80 kept 900, and the two quests the claim prompt had just promised
 * to keep never arrived. The Studio clock sums its minutes here for exactly this
 * reason; the counters that grow with practice sum too. Everything that is a
 * high-water mark or a union still merges as it does for a backup.
 *
 * The freeze wallet is the larger of the two, as the backup merge did before it
 * learned about spends. The bucket's wallet was granted to that copy, one freeze a
 * month, exactly as the account's was — so it is neither an addition (summing would
 * hand the player a second monthly freeze) nor a stale picture of the account's
 * (mergeWallet's premise): a bucket that bought a streak back while signed out
 * spent from its OWN grants, and reading its post-spend balance as the account's
 * emptied a wallet the account never spent. The larger is the most the one player
 * could have banked on either side, and it is bounded by the cap.
 */
export function absorbPersisted(account: Persisted, anon: Persisted): Persisted {
  const merged = mergePersisted(account, anon);
  const at = account.totals;
  const bt = anon.totals;
  return {
    ...merged,
    xp: account.xp + anon.xp,
    questsDone: account.questsDone + anon.questsDone,
    totals: {
      ...merged.totals,
      runs: at.runs + bt.runs,
      greens: at.greens + bt.greens,
      perfects: at.perfects + bt.perfects,
      liveRuns: at.liveRuns + bt.liveRuns,
      reportRuns: at.reportRuns + bt.reportRuns,
      greatRuns: at.greatRuns + bt.greatRuns,
    },
    freezes: Math.max(account.freezes, anon.freezes),
  };
}

/**
 * The bucket's bookkeeping, taken in ahead of its numbers: what the account's copy
 * has to know NOW so the engine does not pay for the bucket twice, while the
 * additions themselves wait for the backup (see absorbAnonGamify).
 *
 * History absorbs the bucket's runs in the same pass this runs in, and the engine
 * re-syncs the moment history changes, paying for every run newer than
 * `lastSync`. On a scope the sign-out purged that is "" — so without the bucket's
 * lastSync every signed-out run would be paid again here, and then a third time
 * when the parked bucket lands. The award keys keep today's quests from being
 * re-paid the same way; the unlock dates and the high-water marks are the same
 * either side of the pull.
 *
 * The wallet waits with the numbers, protected days included. Until the pull
 * lands this copy is not the account's, and mergeWallet reads whatever it holds
 * as a picture of the account's: the bucket's spend stamp would make its
 * post-spend balance THE balance, and its protected days alone would be charged
 * to the account as spends it never saw. Either way a wallet the account never
 * spent came back empty. The same goes for a spend made ON this copy in the window
 * — the engine grants the month's freeze to an empty copy at its first sync, and
 * that is enough to buy a day back — which is why there is no offer to spend it on
 * until the pull lands (standingRestoreOffer). The cost of waiting is a few
 * seconds in which a streak bought back while signed out reads as broken.
 */
function adoptBookkeeping(account: Persisted, anon: Persisted): Persisted {
  const merged = mergePersisted(account, anon);
  return {
    ...merged,
    xp: account.xp,
    questsDone: account.questsDone,
    totals: {
      ...merged.totals,
      runs: account.totals.runs,
      greens: account.totals.greens,
      perfects: account.totals.perfects,
      liveRuns: account.totals.liveRuns,
      reportRuns: account.totals.reportRuns,
      greatRuns: account.totals.greatRuns,
    },
    freezes: account.freezes,
    freezesSpentAt: account.freezesSpentAt,
    freezeMonth: account.freezeMonth,
    frozenDays: account.frozenDays,
  };
}

/**
 * A claimed bucket the backup has not yet been added to, under the account's own
 * scoped key so a kill or a sign-out before the pull lands (clearAccount keeps it
 * under the practice hold) does not lose it. Mirrored in memory for the session.
 */
const PENDING_KEY = "tentacle.gamify.pending.v1";

function loadPending(): Persisted | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(scopedKey(PENDING_KEY));
    return raw ? parsePersisted(raw) : null;
  } catch {
    return null;
  }
}

function savePending(p: Persisted | null): void {
  if (!canStore()) return;
  try {
    if (p) localStorage.setItem(scopedKey(PENDING_KEY), JSON.stringify(p));
    else localStorage.removeItem(scopedKey(PENDING_KEY));
  } catch {
    /* quota issues must never break signing in */
  }
}

let pendingAbsorb: Persisted | null = loadPending();

/** Whether the account's backup has been merged into this device for the current
 *  sign-in. A channel nobody registered is one no restore will ever come from. */
function backupLanded(): boolean {
  return useSyncStatus.getState().restored[PRACTICE_CHANNEL] !== null;
}

/**
 * The accountScope adapter's absorb, on the live store: `raw` is the anonymous
 * bucket's serialized snapshot (null when there is none).
 *
 * The sum has to land on the account's numbers, and on a scope the sign-out purged
 * those are not on the device until usePracticeSync's pull lands — a pull with no
 * timeout, retried every few seconds on school Wi-Fi, that the claim prompt does
 * not wait for. Summing onto the empty copy gave 80, and the pull then merged 80
 * with the backup's 900 by "the larger wins": the afternoon was gone exactly as
 * before, whenever the tap beat the network. So until the backup has landed the
 * bucket is PARKED, and the pull adds it once it has the account's copy in hand
 * (settlePendingAbsorb); only its bookkeeping goes in now (adoptBookkeeping). A
 * second bucket parked before the first lands (a sign-out under the practice hold,
 * more signed-out practice, the same account back) folds into the first — both are
 * additions, so they add.
 */
export function absorbAnonGamify(raw: string | null): void {
  if (!raw) return;
  const anon = parsePersisted(raw);
  const local = gamifySnapshot(useGamification.getState());
  // hydrate() persists the result under the account's scoped key.
  if (backupLanded()) {
    useGamification.getState().hydrate(absorbPersisted(local, anon));
    return;
  }
  pendingAbsorb = pendingAbsorb ? absorbPersisted(pendingAbsorb, anon) : anon;
  savePending(pendingAbsorb);
  useGamification.getState().hydrate(adoptBookkeeping(local, anon));
}

/**
 * The restored account with the parked bucket added in. usePracticeSync calls this
 * on the merged snapshot before applying it, so the sum rides the same hydrate and
 * push as the restore; a no-op when nothing is parked.
 */
export function settlePendingAbsorb(restored: Persisted): Persisted {
  const pending = pendingAbsorb ?? loadPending();
  if (!pending) return restored;
  pendingAbsorb = null;
  savePending(null);
  return absorbPersisted(restored, pending);
}

/** Test seam: what is parked for the active scope, if anything. */
export function _pendingAbsorbForTests(): Persisted | null {
  return pendingAbsorb;
}

/** Coerce a partial/untrusted snapshot (e.g. the account backup) into a valid
 *  Persisted, filling any missing field with its empty default — same posture as
 *  load(): trust our own serialized shape, defend only against missing keys. */
export function normalizePersisted(p: Partial<Persisted> | null | undefined): Persisted {
  return {
    ...emptyPersisted(),
    ...(p ?? {}),
    totals: { ...emptyTotals(), ...(p?.totals ?? {}) },
  };
}

function parsePersisted(raw: string | null): Persisted {
  try {
    if (!raw) return emptyPersisted();
    const p = JSON.parse(raw) as Partial<Persisted>;
    return {
      ...emptyPersisted(),
      ...p,
      totals: { ...emptyTotals(), ...(p.totals ?? {}) },
    };
  } catch {
    return emptyPersisted();
  }
}

function load(): Persisted {
  if (!canStore()) return emptyPersisted();
  try {
    return parsePersisted(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return emptyPersisted();
  }
}

function save(p: Persisted): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(p));
  } catch {
    /* quota issues must never break practicing */
  }
}

interface GamifyState extends Persisted {
  /** Pending celebration toasts, oldest first (not persisted). */
  celebrations: Celebration[];
  /** `practiceMs` is the Studio lifetime clock (see AchievementCtx.practiceMs). */
  sync: (runs: PracticeRun[], now?: Date, practiceMs?: number, bests?: PieceBestsMap) => void;
  /** Replace the persisted snapshot wholesale (account sync, after a merge). */
  hydrate: (p: Persisted) => void;
  dismissCelebration: () => void;
  /** Bank XP a Hatchery potion paid. Merged by max like every other XP, so it
   *  can be lost to a busier device but never doubled. */
  addXp: (n: number) => void;
  /** Buy a broken streak back: one freeze per missed day (see restoreOffer). */
  restoreStreak: (offer: RestoreOffer) => void;
  /** Let a broken streak go, and don't ask again for the streak that ended on
   *  `anchor` (its lastPracticedDay). */
  declineRestore: (anchor: string) => void;
}

/** The persisted slice of the store (drops the transient celebration queue). */
export function gamifySnapshot(s: Persisted): Persisted {
  return {
    xp: s.xp,
    awarded: s.awarded,
    questsDone: s.questsDone,
    unlocked: s.unlocked,
    totals: s.totals,
    bestStreak: s.bestStreak,
    lastSync: s.lastSync,
    freezes: s.freezes,
    freezesSpentAt: s.freezesSpentAt,
    freezeMonth: s.freezeMonth,
    frozenDays: s.frozenDays,
    declinedRestore: s.declinedRestore,
  };
}

export const useGamification = create<GamifyState>((set, get) => ({
  ...load(),
  celebrations: [],

  sync: (runs, now = new Date(), practiceMs = 0, bests = {}) => {
    const s = get();
    const fresh: Celebration[] = [];

    // New runs = recorded since the last sync (run dates are recording-time
    // ISO strings, so a plain string compare orders them).
    const newRuns = runs.filter((r) => r.date > s.lastSync);
    let xp = s.xp;
    let totals = s.totals;
    for (const r of newRuns) {
      xp += runXp(r);
      totals = applyRunToTotals(totals, r);
    }
    const lastSync = newRuns.reduce((m, r) => (r.date > m ? r.date : m), s.lastSync);

    // Level-up moment: a silent number becomes a felt one.
    const prevLevel = levelFromXp(s.xp).level;
    const level = levelFromXp(xp).level;
    if (level > prevLevel)
      fresh.push({ kind: "level", title: "Level up!", detail: `You reached level ${level}.` });

    // Streak freeze / rest day. Grant the free monthly freeze (also seeds the
    // very first month). Spending is NOT automatic: a broken streak is offered
    // back to the player (StreakRestorePrompt reads restoreOffer()), so the
    // bank only ever moves on a yes and the banked count always means what it
    // says. sync() therefore just keeps the wallet stocked.
    const month = monthOf(now.toISOString());
    let freezes = s.freezes;
    let freezeMonth = s.freezeMonth;
    if (freezeMonth !== month) {
      freezes = Math.min(MAX_FREEZES, freezes + MONTHLY_FREEZE);
      freezeMonth = month;
    }
    const frozenSet = new Set(s.frozenDays);
    const frozenDays = s.frozenDays;

    // Streak high-water mark + a once-a-day "streak extended" cheer.
    const streak = streakDays(runs, now, frozenSet);
    const bestStreak = Math.max(s.bestStreak, streak);
    if (newRuns.length > 0 && streak >= 2) {
      const today = dayOf(now.toISOString());
      const oldRuns = runs.filter((r) => r.date <= s.lastSync);
      const firstToday = !oldRuns.some((r) => dayOf(r.date) === today);
      if (firstToday)
        fresh.push({
          kind: "streak",
          title: `${streak}-day streak!`,
          detail: "Keep the curl alive!",
        });
    }

    // Daily quests: pay XP and glimmers exactly once per (day, quest). Only
    // TODAY's keys are ever re-checked, and today's are the newest in the list,
    // so the hundred-key cap can never resurrect a quest to be paid twice.
    const awarded = [...s.awarded];
    let questsDone = s.questsDone;
    for (const q of questProgress(dailyQuests(dayOf(now.toISOString())), runs, now, bests)) {
      if (q.done && !awarded.includes(q.awardKey)) {
        awarded.push(q.awardKey);
        track("practice_completed", { kind: "quest" });
        xp += q.def.xp;
        questsDone += 1;
        fresh.push({
          kind: "quest",
          title: "Quest complete!",
          detail: q.def.title,
          xp: q.def.xp,
        });
      }
    }

    // Achievements (judged on lifetime facts, so they also unlock retroactively
    // for players upgrading with existing history).
    const unlocked = { ...s.unlocked };
    const ctx = { totals, bestStreak, xp, level, practiceMs };
    for (const id of newlyUnlocked(ctx, unlocked)) {
      unlocked[id] = now.toISOString();
      const def = ACHIEVEMENTS.find((a) => a.id === id)!;
      fresh.push({
        kind: "badge",
        title: "Badge earned!",
        detail: def.title,
        glyph: def.glyph,
        tier: def.tier,
      });
    }

    const changed =
      xp !== s.xp ||
      lastSync !== s.lastSync ||
      bestStreak !== s.bestStreak ||
      awarded.length !== s.awarded.length ||
      questsDone !== s.questsDone ||
      Object.keys(unlocked).length !== Object.keys(s.unlocked).length ||
      freezes !== s.freezes ||
      freezeMonth !== s.freezeMonth ||
      frozenDays.length !== s.frozenDays.length;
    if (!changed) return;

    const next: Persisted = {
      xp,
      awarded: awarded.slice(-MAX_AWARD_KEYS),
      questsDone,
      unlocked,
      totals,
      bestStreak,
      lastSync,
      freezes,
      freezesSpentAt: s.freezesSpentAt,
      freezeMonth,
      frozenDays,
      declinedRestore: s.declinedRestore,
    };
    save(next);
    set({ ...next, celebrations: [...s.celebrations, ...fresh] });
  },

  restoreStreak: (offer) =>
    set((s) => {
      // Guard the wallet here too, not just in the prompt: one freeze per day,
      // and never more days than the bank can pay for.
      if (offer.days.length === 0 || offer.days.length > s.freezes) return {};
      const next: Persisted = {
        ...gamifySnapshot(s),
        freezes: s.freezes - offer.days.length,
        // Stamp the spend, so a merge with a copy that never saw it does not put
        // the freezes back (see mergeWallet).
        freezesSpentAt: new Date().toISOString(),
        frozenDays: [...offer.days, ...s.frozenDays].slice(0, MAX_FROZEN_DAYS),
        bestStreak: Math.max(s.bestStreak, offer.streak),
        // A restore answers the standing question, so any old refusal is spent.
        declinedRestore: "",
      };
      save(next);
      return {
        ...next,
        celebrations: [
          ...s.celebrations,
          {
            kind: "streak" as const,
            title: "Streak restored!",
            detail: `Your ${offer.streak}-day streak is back.`,
          },
        ],
      };
    }),

  declineRestore: (anchor) =>
    set((s) => {
      if (!anchor || s.declinedRestore === anchor) return {};
      const next: Persisted = { ...gamifySnapshot(s), declinedRestore: anchor };
      save(next);
      return next;
    }),

  hydrate: (p) =>
    set(() => {
      save(p);
      return gamifySnapshot(p);
    }),

  dismissCelebration: () => set((s) => ({ celebrations: s.celebrations.slice(1) })),
  addXp: (n) => {
    if (!(n > 0)) return;
    const s = get();
    const next = { ...gamifySnapshot(s), xp: s.xp + Math.floor(n) };
    save(next);
    set({ xp: next.xp });
  },
}));

accountScope.register({
  reload: () => {
    // Pending toasts belong to the previous scope's play — drop them.
    useGamification.setState({ ...load(), celebrations: [] });
    // …and a parked bucket belongs to the scope that parked it.
    pendingAbsorb = loadPending();
  },
  // Not the backup merge: the bucket is practice the account has never seen, and
  // its counters ADD (see absorbPersisted) — once the backup is here to add to.
  absorbAnon: (readAnon) => absorbAnonGamify(readAnon(KEY)),
});

/**
 * Mount once (in App): keeps the gamification store in step with practice
 * history, so quests/XP/badges react to runs from every section.
 */
export function useGamificationEngine(): void {
  const runs = useHistory((s) => s.runs);
  // The quests that ask about a personal record need the archive's bests: the
  // run list is a 200-run display cache, and this is the writer that PAYS for a
  // quest, so judging it on the cache alone would hand out XP for a "new
  // fastest tempo" the player had already beaten. See state/usePieceBests.
  const bests = usePieceBests();
  const sync = useGamification((s) => s.sync);
  // The Studio clock advances without producing runs, so the time badges need
  // it as a second trigger. Watching whole minutes (not raw ms) keeps this to
  // one re-sync a minute while a session is live, instead of one a tick.
  const practiceMinutes = useStudioSession((s) => Math.floor(s.totals.lifetimeMs / 60_000));
  useEffect(() => {
    sync(runs, new Date(), practiceMinutes * 60_000, bests);
    // Mirror the new state onto the iOS home-screen widgets (no-op elsewhere).
    const g = useGamification.getState();
    void publishWidgetSnapshot(
      buildWidgetSnapshot(runs, g.xp, new Date(), new Set(g.frozenDays), bests),
    );
  }, [runs, sync, practiceMinutes, bests]);
}

/**
 * The streak the player could buy back right now, or null. Null once they've
 * turned this one down — the refusal is keyed on the day the streak ended, so
 * it holds as the gap widens rather than re-asking tomorrow — and null until the
 * device's copy is the account's (`landed`).
 *
 * The prompt this feeds is the wallet's only spending path, and on a scope the
 * sign-out purged the wallet is not the account's until usePracticeSync's pull
 * lands: the engine's first sync grants the month's freeze to the empty copy, and
 * the runs history took in from a claimed bucket are enough for a streak to read
 * as broken. A restore paid from that one freeze stamps this copy as the one that
 * spent last, and the pull then reads its post-spend zero as the account's balance
 * (mergeWallet) — the account's whole bank gone, whichever device asks. So there
 * is no offer while the copy is still a fragment; once the pull lands the offer is
 * measured on the account's history and paid from the account's wallet. The
 * prompt belongs to arriving anyway (StreakRestorePrompt), and arriving in an
 * account is the moment its backup is here.
 */
export function standingRestoreOffer(
  runs: PracticeRun[],
  frozenDays: string[],
  freezes: number,
  declined: string,
  landed: boolean,
  now: Date,
): RestoreOffer | null {
  if (!landed) return null;
  const offer = restoreOffer(runs, new Set(frozenDays), freezes, now);
  return offer && offer.anchor !== declined ? offer : null;
}

/** Reactive form of standingRestoreOffer, over the live stores. */
export function useStreakRestoreOffer(): RestoreOffer | null {
  const runs = useHistory((s) => s.runs);
  const freezes = useGamification((s) => s.freezes);
  const frozenDays = useGamification((s) => s.frozenDays);
  const declined = useGamification((s) => s.declinedRestore);
  const landed = useLocalStateComplete(useCommunityAuth((s) => s.token));
  return standingRestoreOffer(runs, frozenDays, freezes, declined, landed, new Date());
}
