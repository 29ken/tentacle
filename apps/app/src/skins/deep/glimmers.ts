/**
 * Glimmers — what practice buys.
 *
 * Glimmers come from PLAYING — never from money, and never from merely opening
 * the app. Four things pay, and they are the four things the app already asks
 * for, so the purse is one number that every part of the loop feeds:
 *
 *   • the day        — fifteen minutes at the instrument earns DAILY, and from
 *                      there a glimmer a minute to the cap (earnedOnDay);
 *   • turning up — a day the app was opened pays OPEN_REWARD (openGlimmers);
 *   • the day's quests — QUEST_GLIMMERS each, so a day cleared is seventy-five;
 *   • the medal cabinet — TIER_GLIMMERS, once per badge, for the long haul.
 *
 * TIME IS THE BIGGEST EARNER AND THAT IS THE POINT (Ken, 2026-09-07). Past the
 * first quarter hour a minute is worth a glimmer, flat, to DAY_CAP — one rule a
 * child can check against the studio clock without a table, and the thing we
 * actually want them doing. Quests come second at seventy-five: they ask for
 * something specific, which is worth paying for, but never more than playing.
 *
 * The two are deliberately interchangeable at the margin: seventy-five minutes
 * of extra practice and a day's three quests are worth exactly the same, so
 * neither route is the "right" one.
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
/** What reaching it is worth — the same as turning up (OPEN_REWARD), so the
 *  first quarter-hour at the instrument is never worth less than the tap that
 *  opened the app. Fifteen for fifteen minutes also starts the 1:1 run below. */
export const DAILY = 15;
/** Past that, every further stretch of this many minutes… */
export const STEP_MIN = 5;
/** …pays this. STEP_MIN and PER_STEP are equal on purpose, and with DAILY equal
 *  to DAILY_AT_MIN that makes the whole ladder 1:1 — from the fifteenth minute
 *  to the ninetieth, MINUTES ARE GLIMMERS (Ken, 2026-09-07). Practice keeps
 *  paying: more time at the instrument is the behaviour we actually want, and
 *  idle time was never billed to begin with (billableMs). */
export const PER_STEP = 5;
/**
 * The most a day at the instrument can pay, and — because the ladder is 1:1 —
 * also the minute it is reached at: NINETY. With OPEN_REWARD a day of nothing
 * but playing is worth a hundred and five.
 *
 * Practising past ninety minutes is its own reward. The cap is not there to
 * stop anyone; it is there so one enormous Saturday cannot outweigh a week of
 * turning up, which is the habit the app is actually trying to build.
 */
export const DAY_CAP = 90;
/** What opening the app pays, once a day, whether or not you practise. Equal to
 *  DAILY so that turning up never out-earns playing (Ken, 2026-09-07). */
export const OPEN_REWARD = 15;
/** The first open ever pays a full draw (PULL_COST — hatcheryLoop.test pins the
 *  two together), so a new player can pull on day one rather than discovering
 *  the Hatchery and then waiting a week for it. */
export const WELCOME = 150;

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
  "eye:content": 15,
  "eye:shy": 15,
  "eye:squint": 20,
  "eye:dizzy": 20,
  "eye:bright": 20,
  "eye:teary": 25,
  "eye:fierce": 25,
  "eye:pixel": 30,
  "eye:heart": 30,
  "eye:moon": 30,
  "eye:clef": 40,
  "eye:goldleaf": 45,
  "eye:prism": 45,
  "eye:nacre": 55,
  "eye:lantern": 60,
  "eye:galaxy": 65,
  // mouths — his own smile is free
  "mouth:open": 15,
  "mouth:oh": 15,
  "mouth:neutral": 15,
  "mouth:grin": 20,
  "mouth:smirk": 20,
  "mouth:tongue": 25,
  "mouth:wavy": 25,
  "mouth:cat": 15,
  "mouth:pout": 15,
  "mouth:frown": 15,
  "mouth:bite": 20,
  "mouth:gasp": 20,
  "mouth:tooth": 20,
  "mouth:laugh": 25,
  "mouth:whistle": 25,
  "mouth:kiss": 25,
  "mouth:sing": 30,
  "mouth:fangs": 30,
  "mouth:hum": 30,
  "mouth:chirp": 35,
  "mouth:gleam": 40,
  // cheeks — the gold dots are free
  "cheek:blush": 15,
  "cheek:freckles": 20,
  "cheek:lume": 25,
  "cheek:sparkle": 25,
  "cheek:swirl": 30,
  "cheek:bubbles": 15,
  "cheek:hearts": 20,
  "cheek:stars": 20,
  "cheek:stripes": 20,
  "cheek:teardrop": 20,
  "cheek:scales": 25,
  "cheek:spots": 25,
  "cheek:reef": 25,
  "cheek:notes": 30,
  "cheek:circuit": 30,
  "cheek:pearl": 35,
  "cheek:rune": 40,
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
  bandana: 20,
  bow: 20,
  visor: 25,
  cap: 25,
  beret: 25,
  bucket: 30,
  earmuffs: 30,
  catears: 30,
  propeller: 35,
  ushanka: 35,
  chef: 35,
  finhat: 35,
  mushroom: 40,
  wizard: 40,
  cowboy: 40,
  mortarboard: 40,
  santa: 45,
  tricorn: 45,
  antlers: 45,
  laurel: 45,
  knight: 50,
  halo: 50,
  nautilus: 55,
  anemone: 55,
  wig: 60,
  jellyhat: 60,
  metronome: 65,
  diver: 70,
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

/** What one day at the instrument is worth: fifteen for the first fifteen
 *  minutes, then a glimmer a minute to DAY_CAP — plus one glimmer per refine
 *  point worn that day.
 *
 *  A short-charge day pays the flat DAILY and NOTHING else: no step bonus and
 *  no refine bonus. That is what stops the charge being farmable — twelve
 *  minutes earns the same twenty as fifteen while also burning a charge, so
 *  farming is strictly worse than simply practising. */
export function earnedOnDay(ms: number, day = "", ctx: EarnCtx = NO_EARN_CTX): number {
  if (!(ms >= DAILY_AT_MS)) return day && ctx.short.has(day) ? DAILY : 0;
  const base = Math.min(DAY_CAP, DAILY + Math.floor((ms - DAILY_AT_MS) / STEP_MS) * PER_STEP);
  return base + (day ? (ctx.worn[day] ?? 0) : 0);
}

/**
 * What turning up has paid.
 *
 * A day the app was opened pays OPEN_REWARD, and the first one ever pays a
 * whole draw. That is the daily reward, and it is the ONE thing in this purse
 * that is not derived from practice — it is a set of day keys the device wrote
 * when the home screen mounted, union-merged like everything else in the log.
 * It is deliberately not a streak: a missed day costs nothing but that day.
 */
/**
 * A real calendar day, not merely a ten-character string.
 *
 * `opened` is union-merged out of the synced log, so it is untrusted input on
 * exactly the same footing as questsDone — and this is the one earner paid PER
 * ENTRY, so a length check alone let any ten characters mint OPEN_REWARD. The
 * round-trip also rejects a well-shaped impossibility like 2026-13-45.
 */
function isDayKey(d: unknown): d is string {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
}

export function openGlimmers(opened: string[]): number {
  const days = new Set(opened.filter(isDayKey));
  if (days.size === 0) return 0;
  return WELCOME + (days.size - 1) * OPEN_REWARD;
}

/** Everything practice has earned, over every day the studio still remembers. */
export function earnedGlimmers(totals: StudioTotals, ctx: EarnCtx = NO_EARN_CTX): number {
  let out = 0;
  for (const [day, ms] of Object.entries(totals.daily ?? {})) out += earnedOnDay(ms, day, ctx);
  return out;
}

/**
 * What the daily quests have paid, over every one ever cleared.
 *
 * Three quests a day, twenty-five each, so a day cleared is seventy-five — the
 * largest single thing a day can be worth. `questsDone` is guarded rather than trusted:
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
const BADGE_VALUE: ReadonlyMap<string, number> = new Map(
  ACHIEVEMENTS.map((a) => [a.id, TIER_GLIMMERS[a.tier]]),
);

export function achievementGlimmers(badges: string[]): number {
  let out = 0;
  // Built once at module load rather than scanned per badge: this runs on every
  // render of every screen that shows the purse, and the cabinet is ~40 long.
  for (const id of new Set(badges)) out += BADGE_VALUE.get(id) ?? 0;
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
  /** Days the app was opened (useGacha.opened). */
  opened: string[];
  /** What the glimmer potions have paid (gacha.potionGlimmers). */
  potions: number;
}

export const NO_LOOP: LoopEarnings = { questsDone: 0, badges: [], opened: [], potions: 0 };

export function loopGlimmers(loop: LoopEarnings = NO_LOOP): number {
  const potions = Number.isFinite(loop.potions) ? Math.max(0, loop.potions) : 0;
  return questGlimmers(loop.questsDone) + achievementGlimmers(loop.badges) + openGlimmers(loop.opened) + potions;
}

/**
 * What one draw from the Hatchery costs.
 *
 * Glimmers are the app's ONE purse: accessories are no longer sold, so the only
 * thing practice buys is a draw. What the old prices still do is set RARITY (a
 * 90-glimmer crown is Legendary because it was always the dearest thing on the
 * shelf).
 *
 * THE DAY IS PRICED OFF THIS NUMBER, not the other way round (Ken, 2026-09-06).
 * The sentence it is priced to is: OPEN THE APP, PLAY AN HOUR, CLEAR THE DAY'S
 * QUESTS — that is one draw, exactly (glimmers.test pins it). A player who does
 * more than that gets there sooner; the day's ceiling is 180, so a truly full
 * day is a draw and a fifth.
 *
 * Every other earner is a fraction of the same number: WELCOME is one draw, the
 * dearest potion nine tenths, the overflow rebate under a half, the whole medal
 * cabinet about eleven. Move the price and they all move.
 *
 * The pool holds potions as well as parts: at a measured 19.35% potion share, a
 * draw that yields a COSMETIC effectively costs about 186.
 */
export const PULL_COST = 150;

/**
 * Five draws, for a shade under five singles.
 *
 * The bundle is the one discount in the purse, and the receipt keeps it honest:
 * each of the five records is stamped MULTI_UNIT, never PULL_COST, so the fold
 * over the log (spentOnDraws) charges exactly what was paid, and a later price
 * change never reprices history (DrawRec.c). MULTI_UNIT is the number that is
 * chosen and MULTI_COST derives from it, because a receipt is an integer per
 * draw — a bundle price that did not divide by five could not be stamped.
 *
 * The bundle is bought whole or not at all (useHatchery.drawRun): delivering
 * three of the five at the bundle rate would be a discount on singles.
 *
 * Five and not ten because of what a day can pay: a perfect day is one draw,
 * so the bundle is a little under five perfect days and ×10 would be a
 * fortnight of them.
 */
export const MULTI = 5;
export const MULTI_UNIT = 140;
export const MULTI_COST = MULTI_UNIT * MULTI;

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
  // `unlocked` is what was BOUGHT while the shop existed. The shop is gone, and
  // those purchases were made under a different derivation (often with the
  // testing dial), so charging for them now is a second phantom debt: a tester
  // wearing a beanie and an eyepatch owed 90 against a 130-glimmer welcome.
  // The parts stay owned; the receipt is not carried forward.
  void unlocked;
  return Math.max(0, earned - spentDraws);
}

/**
 * The purse under the testing override: the amount dialled in stands in for
 * what practice EARNED, so spending still comes off it and the shop can be
 * watched paying for things — the one behaviour a flat "you have N" would
 * hide. Never below zero: dial in less than has already been spent and the
 * answer is an empty purse, not a debt.
 */
export function forcedBalance(dialled: number): number {
  // The dial IS the purse. Subtracting the spend from it meant "give me 130"
  // showed 0 to anyone who had ever drawn; instead a draw writes the dial down
  // (useHatchery.drawRun), so the tester sees N, draws, and sees N - 130.
  return Math.max(0, Math.floor(dialled));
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
  /** Testing: forget every purchase. Persists, unlike a bare setState. */
  reset: () => void;
  /** Adopt the account's set (from the backup) — only ever adds. */
  hydrate: (unlocked: string[]) => void;
}

export const useGlimmers = create<WalletStore>((set, get) => ({
  ...load(),
  owns: (id) => get().unlocked.includes(id),
  reset: () => {
    const next = { unlocked: [] };
    save(next);
    set(next);
  },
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
