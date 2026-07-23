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
import {
  dayOf,
  monthOf,
  planFreezes,
  streakDays,
  type PracticeRun,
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
  unlocked: Record<string, string>; // achievement id → ISO unlock date
  totals: LifetimeTotals;
  bestStreak: number;
  lastSync: string; // ISO date of the newest run already counted
  /** Streak-freezes on hand (rest days you can bank). */
  freezes: number;
  /** YYYY-MM of the last monthly freeze grant (so it grants once per month). */
  freezeMonth: string;
  /** YYYY-MM-DD days a freeze has protected (bounded, newest first). */
  frozenDays: string[];
}

function emptyPersisted(): Persisted {
  return {
    xp: 0,
    awarded: [],
    unlocked: {},
    totals: emptyTotals(),
    bestStreak: 0,
    lastSync: "",
    freezes: 0,
    freezeMonth: "",
    frozenDays: [],
  };
}

/**
 * Reconcile two gamification snapshots (the device and the account backup) on
 * sign-in. XP and the lifetime counters are monotonic, so the larger wins;
 * unlocked badges union keeping the earliest unlock date; freeze bookkeeping
 * takes the most-advanced values. Nothing earned on either side is lost.
 */
export function mergePersisted(a: Persisted, b: Persisted): Persisted {
  const unlocked: Record<string, string> = { ...a.unlocked };
  for (const [id, date] of Object.entries(b.unlocked)) {
    if (!unlocked[id] || date < unlocked[id]) unlocked[id] = date;
  }
  return {
    xp: Math.max(a.xp, b.xp),
    awarded: [...new Set([...a.awarded, ...b.awarded])].sort().slice(-MAX_AWARD_KEYS),
    unlocked,
    totals: mergeTotals(a.totals, b.totals),
    bestStreak: Math.max(a.bestStreak, b.bestStreak),
    lastSync: a.lastSync > b.lastSync ? a.lastSync : b.lastSync,
    freezes: Math.max(a.freezes, b.freezes),
    freezeMonth: a.freezeMonth > b.freezeMonth ? a.freezeMonth : b.freezeMonth,
    frozenDays: [...new Set([...a.frozenDays, ...b.frozenDays])]
      .sort((x, y) => (x < y ? 1 : -1))
      .slice(0, MAX_FROZEN_DAYS),
  };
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
  sync: (runs: PracticeRun[], now?: Date, practiceMs?: number) => void;
  /** Replace the persisted snapshot wholesale (account sync, after a merge). */
  hydrate: (p: Persisted) => void;
  dismissCelebration: () => void;
}

/** The persisted slice of the store (drops the transient celebration queue). */
export function gamifySnapshot(s: Persisted): Persisted {
  return {
    xp: s.xp,
    awarded: s.awarded,
    unlocked: s.unlocked,
    totals: s.totals,
    bestStreak: s.bestStreak,
    lastSync: s.lastSync,
    freezes: s.freezes,
    freezeMonth: s.freezeMonth,
    frozenDays: s.frozenDays,
  };
}

export const useGamification = create<GamifyState>((set, get) => ({
  ...load(),
  celebrations: [],

  sync: (runs, now = new Date(), practiceMs = 0) => {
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
    // very first month), then auto-spend freezes to bridge missed days so a
    // real-life gap doesn't reset an earned streak — the genre's biggest
    // retention lever, and pure client logic.
    const month = monthOf(now.toISOString());
    let freezes = s.freezes;
    let freezeMonth = s.freezeMonth;
    if (freezeMonth !== month) {
      freezes = Math.min(MAX_FREEZES, freezes + MONTHLY_FREEZE);
      freezeMonth = month;
    }
    const frozenSet = new Set(s.frozenDays);
    let frozenDays = s.frozenDays;
    const toFreeze = planFreezes(runs, frozenSet, freezes, now);
    if (toFreeze.length > 0) {
      freezes -= toFreeze.length;
      for (const d of toFreeze) frozenSet.add(d);
      frozenDays = [...toFreeze, ...s.frozenDays].slice(0, MAX_FROZEN_DAYS);
      fresh.push({
        kind: "streak",
        title: "Streak saved!",
        detail: `A freeze protected your ${streakDays(runs, now, frozenSet)}-day streak.`,
      });
    }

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

    // Daily quests: pay XP exactly once per (day, quest).
    const awarded = [...s.awarded];
    for (const q of questProgress(dailyQuests(dayOf(now.toISOString())), runs, now)) {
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

    const changed =
      xp !== s.xp ||
      lastSync !== s.lastSync ||
      bestStreak !== s.bestStreak ||
      awarded.length !== s.awarded.length ||
      Object.keys(unlocked).length !== Object.keys(s.unlocked).length ||
      freezes !== s.freezes ||
      freezeMonth !== s.freezeMonth ||
      frozenDays.length !== s.frozenDays.length;
    if (!changed) return;

    const next: Persisted = {
      xp,
      awarded: awarded.slice(-MAX_AWARD_KEYS),
      unlocked,
      totals,
      bestStreak,
      lastSync,
      freezes,
      freezeMonth,
      frozenDays,
    };
    save(next);
    set({ ...next, celebrations: [...s.celebrations, ...fresh] });
  },

  hydrate: (p) =>
    set(() => {
      save(p);
      return gamifySnapshot(p);
    }),

  dismissCelebration: () => set((s) => ({ celebrations: s.celebrations.slice(1) })),
}));

accountScope.register({
  // Pending toasts belong to the previous scope's play — drop them.
  reload: () => useGamification.setState({ ...load(), celebrations: [] }),
  absorbAnon: (readAnon) => {
    const raw = readAnon(KEY);
    if (!raw) return;
    // Same union semantics as the account-backup merge on sign-in (monotonic
    // maxima — see mergePersisted); hydrate() persists under the scoped key.
    const merged = mergePersisted(gamifySnapshot(useGamification.getState()), parsePersisted(raw));
    useGamification.getState().hydrate(merged);
  },
});

/**
 * Mount once (in App): keeps the gamification store in step with practice
 * history, so quests/XP/badges react to runs from every section.
 */
export function useGamificationEngine(): void {
  const runs = useHistory((s) => s.runs);
  const sync = useGamification((s) => s.sync);
  // The Studio clock advances without producing runs, so the time badges need
  // it as a second trigger. Watching whole minutes (not raw ms) keeps this to
  // one re-sync a minute while a session is live, instead of one a tick.
  const practiceMinutes = useStudioSession((s) => Math.floor(s.totals.lifetimeMs / 60_000));
  useEffect(() => {
    sync(runs, new Date(), practiceMinutes * 60_000);
    // Mirror the new state onto the iOS home-screen widgets (no-op elsewhere).
    const g = useGamification.getState();
    void publishWidgetSnapshot(buildWidgetSnapshot(runs, g.xp, new Date(), new Set(g.frozenDays)));
  }, [runs, sync, practiceMinutes]);
}
