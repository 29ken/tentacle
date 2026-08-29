/**
 * Glimmers — what practice buys.
 *
 * Glimmers come from PLAYING — never from money, and never from merely opening
 * the app. Four things pay, and they are the four things the app already asks
 * for, so the purse is one number that every part of the loop feeds:
 *
 *   • the day        — fifteen minutes at the instrument earns DAILY, and every
 *                      further stretch earns more (earnedOnDay);
 *   • the run of days — an unbroken streak climbs STREAK_LADDER (streakBonus);
 *   • the day's quests — QUEST_GLIMMERS each, so a day cleared is sixty;
 *   • the medal cabinet — TIER_GLIMMERS, once per badge, for the long haul.
 *
 * Time is the floor and quests are the ceiling on purpose: the clock pays for
 * turning up, and the quests pay for doing something specific with the time.
 *
 * WHAT IS FREE IS EXACTLY THE INKY HE ARRIVES AS (Ken, 2026-08-15): round eyes,
 * the smile he was drawn with, gold cheeks, no hat, no extras, and ink. That is
 * a whole, finished character on day one — nothing is missing, nothing nags.
 * Every OTHER eye, mouth, cheek, colourway, hat and extra is bought with
 * glimmers, so the shelf is a reason to practise rather than a menu you empty
 * in the first minute. An accessory bought is owned forever, and anything
 * already being worn keeps working whatever the wallet says.
 *
 * DEN TREASURES DELIBERATELY PAY NOTHING (Ken, 2026-08-12). Their worth is
 * prestige — something to show other players, and something that changes how
 * the app itself looks — not currency. Paying for them would have made the
 * hoard a wallet and flattened two different kinds of reward into one.
 *
 * THE BALANCE IS DERIVED, NOT BANKED. What you have earned is a pure function
 * of the studio's own daily minutes, and only what you SPEND is stored. That
 * buys three things for free: it is retroactive by construction (an existing
 * player opens the shop already holding what their record is worth), it
 * survives a reinstall with the account backup, and it cannot double-pay,
 * because there is no "have I credited this yet?" bookkeeping to get wrong.
 *
 * It settles the farming question by construction too: these are the studio
 * clock's minutes, which are already idle-gated (see billableMs), so a session
 * left running while nobody plays is worth nothing without a special case.
 */
import { create } from "zustand";
import { canStore } from "../../state/canStore.ts";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import type { StudioTotals } from "../../state/studioTime.ts";
import { QUEST_GLIMMERS } from "../../state/quests.ts";
import { ACHIEVEMENTS, TIER_GLIMMERS } from "../../state/achievements.ts";

const KEY = "tentacle.deep.glimmers.v1";

/** Minutes in a day that earn the day's reward. */
export const DAILY_AT_MIN = 15;
/** What reaching it is worth. */
export const DAILY = 15;
/** Past that, every further stretch of this many minutes… */
export const STEP_MIN = 10;
/** …pays this. Practice keeps paying: more time at the instrument is the
 *  behaviour we actually want, and idle time was never billed to begin with. */
export const PER_STEP = 5;

const DAILY_AT_MS = DAILY_AT_MIN * 60_000;
const STEP_MS = STEP_MIN * 60_000;

/**
 * The wallet is a flat set of ids, and part ids are NOT unique across slots —
 * there is a `lume` cheek AND a `lume` colourway, so a bare set would have sold
 * you one and handed you the other. Everything priced therefore carries its
 * slot: `eye:star`, `color:abyss`.
 *
 * Hats and extras keep their BARE ids on purpose: wallets already in the field
 * store them that way, no two of them collide, and leaving them alone means no
 * migration and no player losing a hat they paid for.
 */
export type Slot = "eye" | "mouth" | "cheek" | "hat" | "cos" | "color";

export function partKey(slot: Slot, id: string): string {
  return slot === "hat" || slot === "cos" ? id : `${slot}:${id}`;
}

/**
 * What each thing costs. Three tiers, by how much of him it changes: a face
 * part is about a day's practice, a whole new colour two or three, and the
 * accessories stay where they were — a crown should feel like a thing you
 * saved for, a moustache like a thing you picked up.
 *
 * Absent from this table = free. That is exactly the look he arrives in:
 * `eye:round`, `mouth:smile`, `cheek:gold`, `color:ink`, and no hat or extra.
 */
export const PRICES: Record<string, number> = {
  // eyes — the round ones he was drawn with are free
  "eye:happy": 15,
  "eye:sleepy": 15,
  "eye:startled": 15,
  "eye:dot": 20,
  "eye:wink": 20,
  "eye:cool": 25,
  "eye:star": 30,
  // mouths — his own smile is free
  "mouth:open": 15,
  "mouth:oh": 15,
  "mouth:neutral": 15,
  "mouth:grin": 20,
  "mouth:smirk": 20,
  "mouth:tongue": 25,
  "mouth:wavy": 25,
  // cheeks — the gold dots are free
  "cheek:blush": 15,
  "cheek:freckles": 20,
  "cheek:lume": 25,
  "cheek:sparkle": 25,
  "cheek:swirl": 30,
  // colourways — ink is free
  "color:abyss": 35,
  "color:lume": 35,
  "color:jelly": 40,
  "color:coral": 40,
  "color:sunset": 45,
  "color:kelp": 45,
  "color:rose": 50,
  "color:pebble": 55,
  // hats
  beanie: 40,
  party: 40,
  flower: 40,
  straw: 50,
  tophat: 60,
  captain: 60,
  headphones: 70,
  crown: 90,
  // extras
  moustache: 30,
  lips: 30,
  glasses: 50,
  eyepatch: 50,
};

/** What a key costs; anything absent from the table is free. */
export function priceOf(id: string): number {
  return PRICES[id] ?? 0;
}

/**
 * The order the picker shows options in: what's already yours first, then
 * everything else cheapest-first — so the next thing you can afford is the
 * next thing you see, rather than something buried past four crowns.
 *
 * Within a group the authored order stands (the sort is stable, and the index
 * tiebreak says so out loud), so the free part of a slot keeps the order it
 * was drawn in.
 *
 * `key` maps an option id to its price key, because what a part costs is keyed
 * by slot (see partKey) while the option only knows its own id.
 */
export function pickerOrder<T extends { id: string }>(
  options: T[],
  owns: (id: string) => boolean,
  key: (id: string) => string = (id) => id,
): T[] {
  return options
    .map((o, i) => ({ o, i, mine: owns(o.id) }))
    .sort((a, b) => {
      if (a.mine !== b.mine) return a.mine ? -1 : 1;
      if (!a.mine) {
        const d = priceOf(key(a.o.id)) - priceOf(key(b.o.id));
        if (d !== 0) return d;
      }
      return a.i - b.i;
    })
    .map((x) => x.o);
}

/**
 * What the Hatchery's potions and refinement need in order to price a day.
 *
 * The whole feature turns on ONE signature change: earnedOnDay used to take
 * only milliseconds and had no idea which day it was looking at, so a boost
 * that was active between two dates could not survive a recompute. The purse is
 * derived — every day bucket is re-priced on every render, on every device, for
 * ever — so a boost has to be a property OF THE DAY, not of "now". With the day
 * key in hand, every past and future recompute agrees by construction.
 */
export interface EarnCtx {
  /** Days a short-charge rescued: a [10,15) minute day pays the full DAILY. */
  short: ReadonlySet<string>;
  /** day -> refine points worn while practising it, 0…REFINE_CAP. */
  worn: Readonly<Record<string, number>>;
}

export const NO_EARN_CTX: EarnCtx = { short: new Set(), worn: {} };

/** What one day at the instrument is worth: the day's reward once you reach
 *  fifteen minutes, then more for every further stretch you play — plus one
 *  glimmer per refine point worn that day.
 *
 *  A short-charge day pays the flat DAILY and NOTHING else: no step bonus and
 *  no refine bonus. That is what stops the charge being farmable — twelve
 *  minutes earns the same twenty as fifteen while also burning a charge, so
 *  farming is strictly worse than simply practising. */
export function earnedOnDay(ms: number, day = "", ctx: EarnCtx = NO_EARN_CTX): number {
  if (!(ms >= DAILY_AT_MS)) return day && ctx.short.has(day) ? DAILY : 0;
  const base = DAILY + Math.floor((ms - DAILY_AT_MS) / STEP_MS) * PER_STEP;
  return base + (day ? (ctx.worn[day] ?? 0) : 0);
}

/**
 * The daily reward ladder — what an unbroken run of practice days pays ON TOP
 * of each day's own reward.
 *
 * A day only counts if it earned, i.e. the fifteen minutes are in, so the
 * ladder pays for exactly the thing the economy already pays for: coming back
 * and playing. Seven rungs and then it repeats — a week is a length a child
 * can see the end of, and the seventh is the one worth coming back for.
 *
 * THESE SEVEN NUMBERS ARE THE KNOB. The whole balance of the streak is here:
 * a minimum week is 7 * DAILY = 140 glimmers, and the ladder adds 115 on top,
 * which turns "roughly a draw a week" into "a draw and most of another" for a
 * player who does not miss. Tune the array, not the code around it.
 *
 * It stays DERIVED like everything else in this file: a pure function of the
 * studio's own daily record. Nothing is claimed, nothing is banked, a missed
 * day loses its place with no bookkeeping to get wrong — and it is retroactive
 * by construction, so a player who has been practising for months opens the
 * app already holding what their record was always worth.
 */
export const STREAK_LADDER = [0, 5, 10, 15, 20, 25, 40];

/** What the `nth` day (1-based) of an unbroken run pays on top of the day. */
export function streakBonus(nth: number): number {
  return nth >= 1 ? STREAK_LADDER[(nth - 1) % STREAK_LADDER.length] : 0;
}

const DAY_MS = 86_400_000;

/**
 * A day key as a day NUMBER, so "the day before" is minus one.
 *
 * The keys are local calendar days (studioTime.dayKey) stored as YYYY-MM-DD,
 * and the string is the identity — read and written back through UTC they
 * round-trip exactly, which is all the arithmetic below needs. NaN for a key
 * that is not a date, so junk in the record cannot join a streak.
 */
function dayNum(key: string): number {
  return Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
}

function dayOfNum(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** The day before `key`. Exact where `dayKey(now - 24h)` is not: on the two
 *  days a year the local clock jumps, that subtraction can land back on the
 *  same day or skip one, and a streak must not turn on daylight saving. */
export function prevDay(key: string): string {
  return dayOfNum(dayNum(key) - 1);
}

/**
 * How many days the unbroken run ENDING on `day` is — 0 when that day has not
 * earned yet, so today's rung only lands once today's fifteen minutes are in.
 *
 * ponytail: walks back one day at a time. The record keeps MAX_DAILY_DAYS
 * buckets, so this is bounded by the streak itself and stops at the first gap.
 * A streak longer than the retained record reads as one that starts where the
 * record does — the same shortened-window shrink balanceOf already clamps for.
 */
export function streakOn(
  daily: Record<string, number>,
  day: string,
  ctx: EarnCtx = NO_EARN_CTX,
): number {
  let n = 0;
  // A day a short charge rescued has EARNED, so it keeps the run alive — which
  // is the whole point of the charge: the twelve-minute day before dinner
  // should not cost a child their week.
  for (let d = dayNum(day); earnedOnDay(daily[dayOfNum(d)] ?? 0, dayOfNum(d), ctx) > 0; d--) n++;
  return n;
}

export interface DailyReward {
  /** Which day of the unbroken run today is — or would become, if the day's
   *  minutes are not in yet. 1-based. */
  nth: number;
  /** Its place in the seven-day cycle, 1-based, which is the pip to light. */
  rung: number;
  /** Whether today has earned yet. */
  done: boolean;
  /** What today's place on the ladder pays on top of the day's own reward. */
  bonus: number;
}

/**
 * Where today stands on the ladder.
 *
 * Answers the same question either way round: if today's fifteen minutes are
 * in, today IS the run's last day; if they are not, today is the day after
 * yesterday's run — the rung still to be had. That is what a player is asking
 * when they look at the strip, and it is what makes the strip identical
 * before and after the minutes land except for one pip filling in.
 */
export function dailyReward(
  daily: Record<string, number>,
  today: string,
  ctx: EarnCtx = NO_EARN_CTX,
): DailyReward {
  const run = streakOn(daily, today, ctx);
  const done = run > 0;
  const nth = done ? run : streakOn(daily, prevDay(today), ctx) + 1;
  return {
    nth,
    rung: ((nth - 1) % STREAK_LADDER.length) + 1,
    done,
    bonus: streakBonus(nth),
  };
}

/** Every day the record shows real practice on, oldest first, as day numbers. */
function earningDays(daily: Record<string, number>, ctx: EarnCtx): number[] {
  return Object.entries(daily)
    .filter(([key, ms]) => earnedOnDay(ms, key, ctx) > 0)
    .map(([key]) => dayNum(key))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

/** Everything practice has earned, over every day the studio still remembers:
 *  each day's own reward, plus the ladder that day's place in the run pays. */
export function earnedGlimmers(totals: StudioTotals, ctx: EarnCtx = NO_EARN_CTX): number {
  const daily = totals.daily ?? {};
  let out = 0;
  for (const [day, ms] of Object.entries(daily)) out += earnedOnDay(ms, day, ctx);
  let run = 0;
  let prev = NaN;
  for (const d of earningDays(daily, ctx)) {
    run = d === prev + 1 ? run + 1 : 1;
    prev = d;
    out += streakBonus(run);
  }
  return out;
}

/**
 * What the daily quests have paid, over every one ever cleared.
 *
 * Three quests a day, twenty each, so a day cleared is sixty — the largest
 * single thing a day can be worth. `questsDone` is guarded rather than trusted:
 * a corrupt or hand-edited snapshot must not be able to mint a purse.
 */
export function questGlimmers(questsDone: number): number {
  return Number.isFinite(questsDone) ? Math.max(0, Math.floor(questsDone)) * QUEST_GLIMMERS : 0;
}

/**
 * What the medal cabinet has paid — once per badge, by tier.
 *
 * A pure fold over the unlocked ids, so it is derived outright: a badge cannot
 * pay twice however many times the set is merged between devices. An id we no
 * longer ship pays nothing rather than throwing, the same posture parse() takes
 * with a dropped accessory.
 */
export function achievementGlimmers(badges: string[]): number {
  let out = 0;
  for (const id of new Set(badges)) {
    const def = ACHIEVEMENTS.find((a) => a.id === id);
    if (def) out += TIER_GLIMMERS[def.tier];
  }
  return out;
}

/**
 * What the rest of the loop has paid: the day's quests and the medal cabinet.
 *
 * Bundled like EarnCtx rather than passed as two more positional arguments,
 * because balanceOf already carries five and the next reader should not have to
 * count commas to see which zero is which.
 *
 * Neither needs the `high` floor the studio fold does: `questsDone` is
 * monotonic and `badges` is permanent, so unlike the pruning day buckets these
 * two can only ever grow.
 */
export interface LoopEarnings {
  /** Daily quests cleared, ever (useGamification.questsDone). */
  questsDone: number;
  /** Achievement ids unlocked (the keys of useGamification.unlocked). */
  badges: string[];
}

export const NO_LOOP: LoopEarnings = { questsDone: 0, badges: [] };

export function loopGlimmers(loop: LoopEarnings = NO_LOOP): number {
  return questGlimmers(loop.questsDone) + achievementGlimmers(loop.badges);
}

/**
 * What one draw from the Hatchery costs.
 *
 * Glimmers are the app's ONE purse: accessories are no longer sold, so the only
 * thing practice buys is a draw. What the old prices still do is set RARITY (a
 * 90-glimmer crown is Legendary because it was always the dearest thing on the
 * shelf).
 *
 * 130 rather than 160 because the pool now holds potions as well as parts: at a
 * measured 19.35% potion share, a draw that yields a COSMETIC still effectively
 * costs 161, so the crown chase is not one draw slower for the dilution.
 */
export const PULL_COST = 130;

/**
 */
/** Five draws. Never a discount — the receipt is stamped per draw, so a
 *  discounted pull would be re-billed at full price on the next recompute.
 *  Five and not ten because ten draws is ten weeks of practice: the multi-draw
 *  cinematic was built for a cadence this economy cannot supply. */
export const MULTI = 5;
export const MULTI_COST = PULL_COST * MULTI;

/** What the unlocked set cost.
 *
 *  Accessories can no longer be bought, so this set no longer grows — but it is
 *  NOT zero for a player who bought things while the shop existed, and those
 *  glimmers must stay spent. Refunding them retroactively would hand a veteran
 *  a fistful of free draws for having shopped before the rules changed. */
export function spentGlimmers(unlocked: string[]): number {
  return unlocked.reduce((n, id) => n + priceOf(id), 0);
}

/** Earned, less what was bought back when buying existed, less what has been
 *  drawn. Never below zero: a shortened restore window can only shrink the
 *  earn side, and a purse cannot go into debt. */
/**
 * Earned, less what was bought back when buying existed, less what the Hatchery
 * has taken. Never below zero.
 *
 * `high` is a FLOOR on the earn side, and it is load-bearing rather than
 * belt-and-braces: day buckets prune at 800 days and the account mirror carries
 * 60, while the draw log is permanent. Without it a fresh install restores a
 * couple of months of earnings against a lifetime of draws and derives a purse
 * of exactly zero, for ever.
 */
export function balanceOf(
  totals: StudioTotals,
  unlocked: string[],
  spentDraws = 0,
  ctx: EarnCtx = NO_EARN_CTX,
  high = 0,
  loop: LoopEarnings = NO_LOOP,
): number {
  // The floor guards the STUDIO fold, which is the only part on a rolling
  // window. Quests and badges are added outside it: they never shrink, so
  // folding them under the max would let a stale high swallow new income.
  const earned = Math.max(high, earnedGlimmers(totals, ctx)) + loopGlimmers(loop);
  return Math.max(0, earned - spentGlimmers(unlocked) - spentDraws);
}

/**
 * The purse under the testing override: the amount dialled in stands in for
 * what practice EARNED, so spending still comes off it and the shop can be
 * watched paying for things — the one behaviour a flat "you have N" would
 * hide. Never below zero: dial in less than has already been spent and the
 * answer is an empty purse, not a debt.
 */
export function forcedBalance(dialled: number, unlocked: string[], spentDraws = 0): number {
  return Math.max(0, dialled - spentGlimmers(unlocked) - spentDraws);
}

interface Wallet {
  unlocked: string[];
}

function parse(raw: string | null): Wallet {
  if (!raw) return { unlocked: [] };
  try {
    const p = JSON.parse(raw);
    const list = Array.isArray(p?.unlocked) ? p.unlocked : [];
    // only ids we still sell — a dropped accessory must not keep charging rent
    return { unlocked: list.filter((x: unknown) => typeof x === "string" && x in PRICES) };
  } catch {
    return { unlocked: [] };
  }
}

function load(): Wallet {
  if (!canStore()) return { unlocked: [] };
  try {
    return parse(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return { unlocked: [] };
  }
}

function save(w: Wallet): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(w));
  } catch {
    /* in-memory only */
  }
}

interface WalletStore extends Wallet {
  /** Buy it if `available` covers it. Returns whether it went through. */
  buy: (id: string, available: number) => boolean;
  owns: (id: string) => boolean;
  /** Adopt the account's set (from the backup) — only ever adds. */
  hydrate: (unlocked: string[]) => void;
}

export const useGlimmers = create<WalletStore>((set, get) => ({
  ...load(),
  owns: (id) => get().unlocked.includes(id),
  hydrate: (incoming) => {
    // union, like every other Deep merge: bought on any device is owned here
    const next = { unlocked: [...new Set([...get().unlocked, ...incoming])].filter((id) => id in PRICES) };
    if (next.unlocked.length === get().unlocked.length) return;
    save(next);
    set(next);
  },
  buy: (id, available) => {
    const cur = get();
    if (cur.unlocked.includes(id)) return true; // already yours
    if (!(id in PRICES)) return false;
    if (available < priceOf(id)) return false;
    const next = { unlocked: [...cur.unlocked, id] };
    save(next);
    set(next);
    return true;
  },
}));

accountScope.register({
  reload: () => useGlimmers.setState(load()),
  absorbAnon: (readAnon) => {
    // What you unlocked before signing in belongs to you — unless this account
    // has already bought something of its own.
    if (useGlimmers.getState().unlocked.length > 0) return;
    const anon = parse(readAnon(KEY));
    if (anon.unlocked.length === 0) return;
    save(anon);
    useGlimmers.setState(anon);
  },
});
