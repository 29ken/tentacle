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
  MAX_RUNS,
  dayOf,
  monthOf,
  restoreOffer,
  streakDays,
  type PieceBestsMap,
  type PracticeRun,
  type RestoreOffer,
} from "./history.ts";
import {
  RUN_COUNTERS,
  addCounters,
  applyRunToTotals,
  countRuns,
  emptyCounters,
  emptyTotals,
  maxCounters,
  mergeTotals,
  newlyUnlocked,
  pickCounters,
  subCounters,
  withCounters,
  ACHIEVEMENTS,
  type LifetimeTotals,
  type RunCounters,
  type Tier,
} from "./achievements.ts";
import { dailyQuests, levelFromXp, questProgress, runXp, type Glyph } from "./quests.ts";
import { buildWidgetSnapshot, publishWidgetSnapshot } from "./widgetBridge.ts";
import { readRunsBucket, useHistory } from "./useHistory.ts";
import { usePieceBests } from "./usePieceBests.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useStudioSession } from "./useStudioSession.ts";
import { canStore } from "./canStore.ts";

const KEY = "tentacle.gamify.v1";
/**
 * How long a cleared quest stays in the ledger before it is folded into the
 * banked count. Two devices that both cleared quests since they last met add
 * their ledgers together, so the window is how long a device may stay offline
 * and still have every quest it cleared count in the account — past it, the
 * quests it cleared are still paid on that device but the merge takes the
 * larger banked count rather than the sum (see mergePersisted).
 */
const QUEST_LEDGER_DAYS = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Three quests a day for forty days is 120 keys; the cap only ever bites a
 *  hand-edited or corrupt snapshot, and a key it drops is not banked. */
const MAX_AWARD_KEYS = 150;
/**
 * Runs newer than the checkpoint are counted from the history list; the
 * checkpoint sits this many runs back. Half the list's cap, so that two
 * devices that both filled their window since they last met still have both
 * windows in the merged list — the list is a union of ids capped at MAX_RUNS,
 * and anything past the cap is gone from the fold.
 */
const RUN_WINDOW = MAX_RUNS / 2;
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
  /**
   * The quest ledger: award keys ("YYYY-MM-DD:quest-id") of every quest
   * cleared in the last QUEST_LEDGER_DAYS, sorted. Merged as a set union, so a
   * quest two devices both cleared is one key, and quests they cleared apart
   * are both here — which is what makes `questsDone` add up across devices
   * instead of keeping the busier one. Keys older than the window are folded
   * into `questsBanked` (never dropped), and `questsFrom` records where the
   * fold reached.
   */
  awarded: string[];
  /**
   * Daily quests cleared, ever — what the purse is paid on (QUEST_GLIMMERS).
   *
   * DERIVED: `questsBanked` plus the ledger's length, recomputed by every writer.
   * It is stored, not computed on read, so that everything that shows the purse
   * — and a build from before the ledger, which reads and echoes this number —
   * sees one figure. Nothing may add to it directly: a key pays exactly once
   * however many devices earned it because it is counted from the keys.
   */
  questsDone: number;
  /**
   * Quests whose keys have left the ledger — every key lexicographically below
   * `questsFrom`. Merged by taking the larger, after each copy's own ledger keys
   * below the other's `questsFrom` are folded in (mergePersisted), so a stale
   * copy never adds a key the other side already banked.
   */
  questsBanked: number;
  /**
   * The ledger's lower bound, in key space: keys at or after it are in `awarded`,
   * keys before it are counted in `questsBanked`. A bare day ("2026-08-10") when
   * the pruner set it, since every key of that day sorts after it; a whole key
   * when adopted from a snapshot that predates the ledger, where the oldest key
   * kept is the only certain boundary between what the list holds and what its
   * count remembered. "" until anything has been banked.
   */
  questsFrom: string;
  unlocked: Record<string, string>; // achievement id → ISO unlock date
  /**
   * The lifetime totals as every reader wants them. The six run counters in
   * here are DERIVED — `runsBase` plus a fold over the runs newer than
   * `runsThrough` in the history list — and rewritten by every writer, for the
   * same reasons `questsDone` is stored (see there). The flags and key lists
   * are folded once per new run and merged as unions, as they always were.
   */
  totals: LifetimeTotals;
  /**
   * The run counters as of `runsThrough`. Runs dated at or before it are counted
   * here and nowhere else; runs after it are counted from the history list, so
   * two devices that both practised since they last met both count (the list
   * is a union of run ids). The checkpoint moves only when the list is deep
   * enough that the runs behind it are safe to stop looking at (RUN_WINDOW), and
   * nothing behind it is ever un-earned: a base only grows.
   */
  runsBase: RunCounters;
  /** ISO date of the newest run inside `runsBase`; "" when the base is empty. */
  runsThrough: string;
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
    questsBanked: 0,
    questsFrom: "",
    unlocked: {},
    totals: emptyTotals(),
    runsBase: emptyCounters(),
    runsThrough: "",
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

/* ---- the quest ledger and the run window ---------------------------------- */

/** The ledger a copy would hold if its bound were `from`: sorted, deduplicated,
 *  nothing below the bound, and capped from the old end. */
function ledgerFrom(keys: Iterable<string>, from: string): string[] {
  return [...new Set(keys)]
    .filter((k) => k >= from)
    .sort()
    .slice(-MAX_AWARD_KEYS);
}

/**
 * What a copy has banked as of a bound at or past its own: its banked count
 * plus the ledger keys that bound would have folded. Two copies read at the
 * same bound are counts of the same thing — distinct quests below it — so the
 * larger is the more complete picture and neither can be double-paid.
 */
function questsBankedAt(p: Persisted, from: string): number {
  let n = p.questsBanked;
  for (const k of p.awarded) if (k < from) n += 1;
  return n;
}

/** The counters a copy has as of a checkpoint at or past its own: its base plus
 *  the runs it holds between the two. The run-counter twin of questsBankedAt. */
function runsBaseAt(p: Persisted, runs: PracticeRun[], through: string): RunCounters {
  return addCounters(
    p.runsBase,
    countRuns(runs.filter((r) => r.date > p.runsThrough && r.date <= through)),
  );
}

/** The fold over the runs a checkpoint leaves to the list. */
function windowCounters(runs: PracticeRun[], through: string): RunCounters {
  return countRuns(runs.filter((r) => r.date > through));
}

/** The run lists a merge folds: each copy's own, and their union. */
export interface MergeRuns {
  a: PracticeRun[];
  b: PracticeRun[];
  all: PracticeRun[];
}

/**
 * Reconcile two gamification snapshots (the device and the account backup) on
 * sign-in. XP is monotonic, so the larger wins; unlocked badges union keeping
 * the earliest unlock date; the protected days union and the freeze wallet
 * follows whichever copy moved last (mergeWallet).
 *
 * "The larger wins" reads each copy as a picture of the same total, which holds
 * whenever one side last synced from the other. Two copies that both accrued
 * since they last met (a school iPad off the network and the phone at home)
 * keep only the busier one's XP — the same trade addXp documents for a potion.
 * The one bucket known to be an addition rather than a picture, the anonymous
 * one, is taken in by absorbPersisted instead, which sums.
 *
 * Quests and run counters do NOT take that trade any more. Each is a banked
 * count behind a checkpoint plus a set the two copies union — the quest ledger,
 * the run list — so what both devices did since they last met is counted from
 * the set, once per key or id, and only what fell behind a checkpoint is still
 * "the larger wins". The checkpoint is the later of the two; the copy with the
 * earlier one has its own set folded up to it first (questsBankedAt,
 * runsBaseAt), so both banked counts are counts of the same thing before they
 * are compared. Whichever device asks, the answer is the same.
 *
 * A snapshot from a build that predates the ledger arrives without the
 * checkpoint fields and with its totals echoed as plain numbers. normalizePersisted
 * gives it a checkpoint at the edge of what its lists hold (its counts are
 * honest for everything behind that edge, and the lists are honest in front of
 * it), so the derivation above holds for it too: its echoed total is never
 * added to anything — it is read back into a bank and a ledger and counted
 * from the keys — and a device that holds keys the old build's shorter cap
 * dropped keeps them, because its ledger unions in. The one cost is that such
 * a copy's checkpoint sits at its newest key, so keys the other device cleared
 * before that and has not synced yet fall behind it and are merged by max.
 *
 * `runs` is what lets the counters be folded; a merge without it (a test, or a
 * caller that has no history to hand) falls back to the larger of the stored
 * counters and the larger base, which is the old lossy picture merge.
 */
export function mergePersisted(a: Persisted, b: Persisted, runs?: MergeRuns): Persisted {
  const unlocked: Record<string, string> = { ...a.unlocked };
  for (const [id, date] of Object.entries(b.unlocked)) {
    if (!unlocked[id] || date < unlocked[id]) unlocked[id] = date;
  }
  const questsFrom = a.questsFrom > b.questsFrom ? a.questsFrom : b.questsFrom;
  const awarded = ledgerFrom([...a.awarded, ...b.awarded], questsFrom);
  const questsBanked = Math.max(questsBankedAt(a, questsFrom), questsBankedAt(b, questsFrom));
  const runsThrough = a.runsThrough > b.runsThrough ? a.runsThrough : b.runsThrough;
  const runsBase = runs
    ? maxCounters(runsBaseAt(a, runs.a, runsThrough), runsBaseAt(b, runs.b, runsThrough))
    : maxCounters(a.runsBase, b.runsBase);
  const totals = mergeTotals(a.totals, b.totals);
  return {
    xp: Math.max(a.xp, b.xp),
    awarded,
    questsDone: questsBanked + awarded.length,
    questsBanked,
    questsFrom,
    unlocked,
    totals: runs ? withCounters(totals, addCounters(runsBase, windowCounters(runs.all, runsThrough))) : totals,
    runsBase,
    runsThrough,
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

/** What the anonymous bucket's runs look like from the account's side: the
 *  history list they were merged into, and which of its ids were the bucket's. */
export interface AbsorbCtx {
  runs: PracticeRun[];
  anonIds: ReadonlySet<string>;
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
 * The quests and the run counters are additions to the ACCOUNT'S BANK, behind
 * the account's own checkpoint, never a new checkpoint: the bucket's keys and
 * runs newer than it join the ledger and the list, where they are counted once
 * with whatever the account did on its other devices, and only what is older
 * (or fell off the bucket's own capped list) is added to the bank. Moving the
 * checkpoint up to the bucket's newest instead would have folded the other
 * device's unsynced week behind it, to be merged by max and lost — an ordinary
 * sign-in must not cost a run on the iPad. What the ledger already holds of the
 * bucket's keys is not added again, and the bucket's runs that the list will
 * fold are taken off its counts before they are banked (`ctx`); without the
 * list to hand, the counts are simply summed, which is right whenever the
 * bucket's runs are not in the list.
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
export function absorbPersisted(account: Persisted, anon: Persisted, ctx?: AbsorbCtx): Persisted {
  const merged = mergePersisted(account, anon);
  const questsFrom = account.questsFrom;
  const held = new Set(account.awarded);
  let questsBanked = account.questsBanked + anon.questsBanked;
  for (const k of anon.awarded) if (k < questsFrom && !held.has(k)) questsBanked += 1;
  const awarded = ledgerFrom([...account.awarded, ...anon.awarded], questsFrom);
  const runsThrough = account.runsThrough;
  const inWindow = ctx
    ? countRuns(ctx.runs.filter((r) => ctx.anonIds.has(r.id) && r.date > runsThrough))
    : emptyCounters();
  const runsBase = addCounters(account.runsBase, subCounters(pickCounters(anon.totals), inWindow));
  const counters = ctx
    ? addCounters(runsBase, windowCounters(ctx.runs, runsThrough))
    : addCounters(pickCounters(account.totals), pickCounters(anon.totals));
  return {
    ...merged,
    xp: account.xp + anon.xp,
    awarded,
    questsDone: questsBanked + awarded.length,
    questsBanked,
    questsFrom,
    totals: withCounters(merged.totals, counters),
    runsBase,
    runsThrough,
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
 * The bank and the checkpoints stay the account's. The engine's next sync counts
 * the bucket's runs and keys from the list and the ledger it just joined, so
 * the purse shows them at once — honestly, they are on the device — and when
 * the pull lands the restore takes them back out of the account's own copy
 * before merging (parkedIds), then adds the bucket, so nothing is paid twice.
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
  const awarded = ledgerFrom([...account.awarded, ...anon.awarded], account.questsFrom);
  return {
    ...merged,
    xp: account.xp,
    awarded,
    questsDone: account.questsBanked + awarded.length,
    questsBanked: account.questsBanked,
    questsFrom: account.questsFrom,
    totals: account.totals,
    runsBase: account.runsBase,
    runsThrough: account.runsThrough,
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
 *
 * The bucket's run ids ride with it: by the time the pull lands its runs are in
 * the history list, indistinguishable from the account's, and the restore needs
 * to know which ones to leave out of the account's own count (parkedIds) and
 * which ones the list's fold will pay (absorbPersisted's ctx).
 */
const PENDING_KEY = "tentacle.gamify.pending.v1";

interface Parked {
  gamify: Persisted;
  runIds: string[];
}

function loadPending(): Parked | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(scopedKey(PENDING_KEY));
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Parked> & Partial<Persisted>;
    // A bucket parked by a build that stored the bare snapshot: its runs are
    // in the list under no id we know, so they count from the list alone.
    if (!p.gamify) return { gamify: coercePersisted(p), runIds: [] };
    return { gamify: coercePersisted(p.gamify), runIds: Array.isArray(p.runIds) ? p.runIds : [] };
  } catch {
    return null;
  }
}

function savePending(p: Parked | null): void {
  if (!canStore()) return;
  try {
    if (p) localStorage.setItem(scopedKey(PENDING_KEY), JSON.stringify(p));
    else localStorage.removeItem(scopedKey(PENDING_KEY));
  } catch {
    /* quota issues must never break signing in */
  }
}

let pendingAbsorb: Parked | null = loadPending();

/** Whether the account's backup has been merged into this device for the current
 *  sign-in. A channel nobody registered is one no restore will ever come from. */
function backupLanded(): boolean {
  return useSyncStatus.getState().restored[PRACTICE_CHANNEL] !== null;
}

/**
 * The accountScope adapter's absorb, on the live store: `raw` is the anonymous
 * bucket's serialized snapshot (null when there is none), `anonRuns` the runs
 * of the same bucket — which history has ALREADY merged into its list, since
 * it registered with the scope first (this module imports it, so its body ran
 * first) and the scope absorbs in registration order.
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
export function absorbAnonGamify(raw: string | null, anonRuns: PracticeRun[] = []): void {
  if (!raw) return;
  const anon = parsePersisted(raw);
  const local = gamifySnapshot(useGamification.getState());
  const runIds = anonRuns.map((r) => r.id);
  // hydrate() persists the result under the account's scoped key.
  if (backupLanded()) {
    const runs = useHistory.getState().runs;
    useGamification.getState().hydrate(absorbPersisted(local, anon, { runs, anonIds: new Set(runIds) }));
    return;
  }
  pendingAbsorb = pendingAbsorb
    ? { gamify: absorbPersisted(pendingAbsorb.gamify, anon), runIds: [...new Set([...pendingAbsorb.runIds, ...runIds])] }
    : { gamify: anon, runIds };
  savePending(pendingAbsorb);
  useGamification.getState().hydrate(adoptBookkeeping(local, anon));
}

/** What the parked bucket put on the device ahead of the pull — so the restore
 *  can leave it out of the device's own copy before merging, and add it once. */
export interface ParkedIds {
  runIds: ReadonlySet<string>;
  awardKeys: ReadonlySet<string>;
}

export function parkedIds(): ParkedIds | null {
  const pending = pendingAbsorb ?? loadPending();
  if (!pending) return null;
  return { runIds: new Set(pending.runIds), awardKeys: new Set(pending.gamify.awarded) };
}

/**
 * The restored account with the parked bucket added in. usePracticeSync calls this
 * on the merged snapshot before applying it, so the sum rides the same hydrate and
 * push as the restore; a no-op when nothing is parked. `runs` is the merged list
 * the account's counters will be folded over from here on.
 */
export function settlePendingAbsorb(restored: Persisted, runs: PracticeRun[] = []): Persisted {
  const pending = pendingAbsorb ?? loadPending();
  if (!pending) return restored;
  pendingAbsorb = null;
  savePending(null);
  return absorbPersisted(restored, pending.gamify, { runs, anonIds: new Set(pending.runIds) });
}

/** Test seam: what is parked for the active scope, if anything. */
export function _pendingAbsorbForTests(): Persisted | null {
  return pendingAbsorb?.gamify ?? null;
}
/**
 * Coerce a partial/untrusted snapshot (e.g. the account backup) into a valid
 * Persisted, filling any missing field with its empty default — same posture as
 * load(): trust our own serialized shape, defend only against missing keys.
 *
 * A snapshot without the checkpoints — written by this device before they
 * existed, or by another device still on a build without them, which strips
 * unknown fields and echoes the totals as plain numbers — is given checkpoints
 * at the edge of what its lists hold, so that the derivation everything else
 * relies on holds for it:
 *
 *   · quests: its count is honest for every key it ever paid, and its list is
 *     the newest of them (the old cap sliced from the old end), so the keys it
 *     no longer holds are exactly those below the oldest it does. That key is
 *     the bound; the count less the list is what sits behind it. Never the
 *     empty string: a bound below every key would have the merge read the
 *     banked count as older than keys the OTHER device still holds in its
 *     ledger, and pay them twice.
 *   · runs: its totals cover every run up to `lastSync` (that is what the
 *     engine folds), so that instant is the checkpoint and the totals are the
 *     base. Anything in its list after it is the window.
 *
 * Neither adoption is ever applied to a snapshot that carries the fields, even
 * one whose ledger is empty — "" there is a real bound with nothing behind it.
 */
function coercePersisted(p: Partial<Persisted>): Persisted {
  const out: Persisted = {
    ...emptyPersisted(),
    ...p,
    totals: { ...emptyTotals(), ...(p.totals ?? {}) },
    runsBase: { ...emptyCounters(), ...(p.runsBase ?? {}) },
  };
  if (p.questsFrom === undefined) {
    const keys = [...new Set(out.awarded)].sort();
    out.questsFrom = keys[0] ?? "";
    out.questsBanked = Math.max(0, Math.floor(out.questsDone) - keys.length);
    out.awarded = keys.slice(-MAX_AWARD_KEYS);
    out.questsDone = out.questsBanked + out.awarded.length;
  }
  if (p.runsThrough === undefined) {
    out.runsBase = pickCounters(out.totals);
    out.runsThrough = out.lastSync;
  }
  return out;
}

export function normalizePersisted(p: Partial<Persisted> | null | undefined): Persisted {
  return coercePersisted(p ?? {});
}

function parsePersisted(raw: string | null): Persisted {
  try {
    if (!raw) return emptyPersisted();
    return coercePersisted(JSON.parse(raw) as Partial<Persisted>);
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
    questsBanked: s.questsBanked,
    questsFrom: s.questsFrom,
    unlocked: s.unlocked,
    totals: s.totals,
    runsBase: s.runsBase,
    runsThrough: s.runsThrough,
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

    // The run counters are not what the loop above folded: they are the base
    // behind the checkpoint plus every run the list holds after it, so a run
    // another device recorded in the same window is counted when it arrives in
    // the list and never lost to "the larger wins". The checkpoint advances
    // only when the list is deep enough that the runs behind it are safe to
    // stop looking at — the newest RUN_WINDOW stay in front — folding what it
    // passes into the base before the list's cap can drop it.
    let runsBase = s.runsBase;
    let runsThrough = s.runsThrough;
    const dated = runs.map((r) => r.date).sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));
    const edge = dated[RUN_WINDOW];
    if (edge !== undefined && edge > runsThrough) {
      runsBase = addCounters(runsBase, countRuns(runs.filter((r) => r.date > runsThrough && r.date <= edge)));
      runsThrough = edge;
    }
    // Counts never go down. The list only ever loses a run to "clear practice
    // history", and earned is earned: whatever the window counted and can no
    // longer see is banked at that moment, so the trophies and the lifetime
    // figures survive the clear exactly as they did when they were plain
    // running totals. (A merge cannot get here with less: it folds the same
    // list it hydrates, and the union is never smaller than the device's.)
    const derived = addCounters(runsBase, windowCounters(runs, runsThrough));
    const lost = subCounters(pickCounters(s.totals), derived);
    runsBase = addCounters(runsBase, lost);
    totals = withCounters(totals, addCounters(derived, lost));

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
    // TODAY's keys are ever re-checked, and today's are the newest in the
    // ledger, so neither the window below nor the cap can resurrect a quest to
    // be paid twice. Keys older than the window leave the ledger for the bank
    // first: the ledger is what two devices union, the bank is what they
    // compare, and a key stays in the ledger exactly as long as the other
    // device could still bring a different key of the same age.
    const today = dayOf(now.toISOString());
    const cutoff = dayOf(new Date(now.getTime() - QUEST_LEDGER_DAYS * DAY_MS).toISOString());
    let questsBanked = s.questsBanked;
    let questsFrom = s.questsFrom;
    let awarded = [...s.awarded];
    if (cutoff > questsFrom) {
      questsBanked += awarded.filter((k) => k < cutoff).length;
      awarded = awarded.filter((k) => k >= cutoff);
      questsFrom = cutoff;
    }
    for (const q of questProgress(dailyQuests(today), runs, now, bests)) {
      if (q.done && !awarded.includes(q.awardKey)) {
        awarded.push(q.awardKey);
        track("practice_completed", { kind: "quest" });
        xp += q.def.xp;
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

    awarded = awarded.slice(-MAX_AWARD_KEYS);
    const questsDone = questsBanked + awarded.length;

    const changed =
      xp !== s.xp ||
      lastSync !== s.lastSync ||
      bestStreak !== s.bestStreak ||
      awarded.length !== s.awarded.length ||
      questsDone !== s.questsDone ||
      questsFrom !== s.questsFrom ||
      runsThrough !== s.runsThrough ||
      RUN_COUNTERS.some((k) => totals[k] !== s.totals[k] || runsBase[k] !== s.runsBase[k]) ||
      Object.keys(unlocked).length !== Object.keys(s.unlocked).length ||
      freezes !== s.freezes ||
      freezeMonth !== s.freezeMonth ||
      frozenDays.length !== s.frozenDays.length;
    if (!changed) return;

    const next: Persisted = {
      xp,
      awarded,
      questsDone,
      questsBanked,
      questsFrom,
      unlocked,
      totals,
      runsBase,
      runsThrough,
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
  absorbAnon: (readAnon) => absorbAnonGamify(readAnon(KEY), readRunsBucket(readAnon)),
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
