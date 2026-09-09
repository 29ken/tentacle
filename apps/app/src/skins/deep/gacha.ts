/**
 * The Hatchery — the Deep's one randomised draw, on an append-only draw log.
 *
 * WHAT THIS REVERSES. glimmers.ts once said "nothing is priced in money, timed,
 * or randomised". Ken asked for a real pull; this file is the whole of the
 * randomness, kept in one place so it can be reasoned about — or removed —
 * without unpicking the rest of the skin.
 *
 * THE LEDGER IS A LOG, NOT A SET. Every draw appends one immutable record
 * carrying its own id, its key, its time, the local day, and THE PRICE IT WAS
 * CHARGED. Nothing may ever rewrite a field of an existing record. That single
 * decision buys everything:
 *
 *   · duplicates become expressible at all (a set cannot hold two crowns);
 *   · the spend is the fold `sum(c)`, so the purse stays DERIVED — and a future
 *     release can change the price without repricing a single past draw;
 *   · two devices that both drew offline converge, because merge is union on
 *     ids with a K-minimum tiebreak: idempotent, commutative and associative,
 *     i.e. a join semilattice. Re-merging a state with itself is routine here,
 *     not exceptional — mergeSnapshots runs on every restore AND inside the 409
 *     retry, and the merged blob is pushed back for the next device to merge
 *     against its own copy of the same facts.
 *   · the pity fold becomes order-stable. The old `union(a.won, b.won)` was NOT
 *     order-commutative — union(["crown","beanie"],["party"]) folds to 2 while
 *     union(["party"],["crown","beanie"]) folds to 1 on identical facts, and
 *     each device passes ITS local state first. K gives both devices one total
 *     order.
 *
 * THE REFUSALS. These are refusals, not omissions:
 *   · No duplicate while a first copy is still on the shelf. Chance decides the
 *     ORDER you meet a collection, and only once a tier is fully seen does a
 *     copy start refining the slot. A duplicate is never nothing — but it is
 *     worth a rank, never a currency. No shard economy, no dupe refund.
 *   · No potion mints glimmers. Every glimmer a potion rescues is attached to a
 *     day the child actually practised.
 *   · No wall-clock window. Charges are counted in practice days and wait for
 *     ever, so nothing expires while a child is ill or at school.
 *   · No draw discount and no free draw. `c` is stamped at mint and never
 *     recomputed. A self-funding draw is what makes a gacha compulsive.
 *   · No potion touches odds, pity or luck.
 *   · No timers, no limited banners, no FOMO. Both banners are permanent.
 *   · No money path, ever. Glimmers come from studio minutes and nothing else.
 *     Belgium and the Netherlands ban money-priced randomised draws outright,
 *     and the audience here includes minors.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { BOOSTS, BOOST_SHARE, isBoost, potionsAt } from "./boosts.ts";
import { tierOf, type Banner, type BannerId } from "./banners.ts";
import { PRICES, priceOf } from "./glimmers.ts";

const KEY = "tentacle.deep.gacha.v3";
/** Buckets this replaces. Held in SCOPED_BASES for one release so the sign-out
 *  purge, the rename and first-run adoption still reach them. */
const KEY_OLD = ["tentacle.deep.gacha.v1", "tentacle.deep.gacha.v2"];

/**
 * Three tiers, named the way every gacha names them.
 *
 * The four-tier ladder (common/rare/epic/legendary) is gone: 3★/4★/5★ is what
 * Genshin and Wuthering Waves both use, it is what the star stamp draws, and
 * three rungs is one fewer thing for a child to learn.
 */
export type Rarity = "three" | "four" | "five";

/** Commonest first. `RANK` (HatcheryBits) turns one into 3, 4 or 5 stars. */
export const RARITIES: Rarity[] = ["three", "four", "five"];

/**
 * BASE drop weights, in percent — before the guarantees. The published legend
 * RENDERS from this table.
 *
 * 0.5% for a 5★ is deliberately brutal, and it is Genshin's own number to
 * within a tenth (0.6%). What makes it humane rather than cruel is the pair of
 * guarantees below: a 4★-or-better every five draws, and a 5★ that becomes
 * certain. Read the base rate alone and the top tier looks unreachable; read
 * it with PITY_RAMP and a 5★ arrives about every twenty draws.
 */
export const WEIGHTS: Record<Rarity, number> = {
  three: 94,
  four: 5.5,
  five: 0.5,
};

/**
 * Draws without a 5★ before the next one is guaranteed.
 *
 * THIS NUMBER IS THE ECONOMY. At 150 ✦ a draw and 15–180 ✦ a day, a child draws
 * one to four times a week, so twenty-five draws is six to twenty-five weeks —
 * and the ramp below means the average is nearer twenty draws. Raise it and a
 * 5★ becomes a thing that happens to other people; lower it and 0.5% stops
 * meaning anything at all, because every 5★ comes from the counter instead.
 */
export const PITY_AT = 25;

/**
 * SOFT PITY. 5★ odds in percent on each draw past the base — Genshin's curve,
 * shortened. The first seventeen draws roll at the flat 0.5%; from the
 * eighteenth the odds climb every draw until the twenty-fifth is certain.
 * Indexed from draw PITY_AT - PITY_RAMP.length + 1.
 *
 * THE DOOR RENDERS THIS TABLE. Genshin and WuWa both publish a base and a
 * consolidated rate and hide the curve between them, which is precisely the
 * thing their players build spreadsheets and trackers to recover. There is no
 * reason to hide it from a child.
 */
export const PITY_RAMP = [3, 8, 16, 30, 50, 75, 90, 100];

/** Odds of a 5★ on the next draw, given draws since the last. */
export function fivePct(since: number): number {
  const i = since - (PITY_AT - PITY_RAMP.length);
  return i < 0 ? WEIGHTS.five : PITY_RAMP[Math.min(i, PITY_RAMP.length - 1)];
}

/** The 5★ rate with the ramp folded in — the "incl. guarantee" figure both
 *  games print beside the base. 100 over the expected draws per 5★. */
export function consolidatedFivePct(): number {
  let alive = 1;
  let expect = 0;
  for (let n = 0; alive > 1e-9 && n < PITY_AT; n++) {
    const p = fivePct(n) / 100;
    expect += alive * p * (n + 1);
    alive *= 1 - p;
  }
  return Math.round((100 / expect) * 10) / 10;
}

/** Draws without a 4★-or-better before one is guaranteed. Equal to the ×5, so
 *  every ×5 visibly holds at least one — Genshin's "4★ every ten", halved. */
export const FOUR_FLOOR = 5;

/**
 * A part's rarity comes from its price; a potion carries its own.
 *
 * BOOSTS IS CHECKED FIRST, and it must be: priceOf returns 0 for an unpriced
 * key, so consulting it first would tier every potion "common", sinceLegendary
 * would never reset, and the guarantee would fire every twelve draws for ever.
 */
export function rarityOf(key: string): Rarity {
  const b = BOOSTS[key];
  if (b) return b.rarity;
  const p = priceOf(key);
  // 12 parts at 3★, 18 at 4★, 9 at 5★ — and every tier is non-empty on BOTH
  // banners, which banners.test.ts asserts.
  if (p >= 50) return "five";
  if (p >= 25) return "four";
  return "three";
}

const isPart = (k: string): boolean => k in PRICES;

/* ---- the record ---------------------------------------------------------- */

/**
 * One draw. Immutable from the instant it is minted.
 */
export interface DrawRec {
  /** Identity. Globally unique, and it never carries meaning. */
  i: string;
  /** A pool key: an accessory key from PRICES, or a "potion:*" key. */
  k: string;
  /** ORDER. Device clock, ISO ms — sorts lexicographically = chronologically,
   *  the same convention PracticeRun.date already uses. */
  t: string;
  /** The LOCAL calendar day the drawing device saw. Load-bearing: `t` is UTC
   *  and dayKey() follows the player's own clock, so two devices in different
   *  zones would fold different days out of the same `t`. Recorded, never
   *  derived. */
  d: string;
  /** Glimmers charged, stamped at mint from the PULL_COST in force. The receipt
   *  is per-record, so a price change never reprices history. NOTHING may
   *  recompute this. */
  c: number;
}

const isDrawRec = (x: unknown): boolean => {
  const e = x as DrawRec;
  return (
    !!e &&
    typeof e.i === "string" &&
    typeof e.k === "string" &&
    (isPart(e.k) || isBoost(e.k)) &&
    typeof e.t === "string" &&
    typeof e.d === "string" &&
    // A price, and prices are not negative. The receipt was the one field in the
    // ledger with no bound at all, and the fold that reads it is subtracted from
    // the purse — so a single record edited to a negative charge in the synced
    // practice blob mints glimmers, on every device, for ever: the log is
    // append-only and merges by union, so nothing can take the record back out.
    // There is deliberately no ceiling. The charge is stamped at mint from the
    // price in force, and a release that lowered PULL_COST would then start
    // dropping honestly-bought records — and with them the parts they own.
    Number.isFinite(e.c) &&
    e.c >= 0
  );
};

/** The total order. Ends in `i`, which is unique, so K is injective on records
 *  and no two distinct records tie. */
const K = (e: DrawRec): string => `${e.t}|${e.k}|${e.d}|${e.c}|${e.i}`;

/**
 * Union on ids; where both sides carry an id, the K-minimum wins.
 *
 * Min-on-conflict rather than first-wins costs one comparison and is the
 * difference between a join and a race: first-wins keeps whichever argument came
 * first, and mergeSnapshots always passes the local state first, so two devices
 * disagreeing on one record's content would never converge.
 */
export function mergeDraws(a: DrawRec[], b: DrawRec[]): DrawRec[] {
  const m = new Map<string, DrawRec>();
  for (const e of [...a, ...b]) {
    const cur = m.get(e.i);
    if (!cur || K(e) < K(cur)) m.set(e.i, e);
  }
  return [...m.values()].sort((x, y) => (K(x) < K(y) ? -1 : K(x) > K(y) ? 1 : 0));
}

/* ---- the folds ----------------------------------------------------------- */

/**
 * When the dial stopped billing the real purse.
 *
 * Every draw minted before this was stamped at the full PULL_COST even when the
 * preview dial was the thing that paid for it (fixed in useHatchery.drawRun),
 * and the draw log is permanent — so a tester's pulls stayed charged to
 * practice long after the dial was put away, and the purse read zero for ever.
 * Nothing on the record says which draws those were, so the panel's repair is
 * scoped by time instead: these receipts, and only these, can be cleared.
 * Honest spending after it is never offered back.
 *
 * A week past the fix rather than the day of it, because the build reaches a
 * phone by hand: a draw made on the old build while the new one waits to be
 * installed is poisoned in exactly the same way, and leaving it charged would
 * hand back a purse that is still short.
 */
export const DIAL_ERA_END = "2026-09-13T00:00:00.000Z";

/** What the clearable era still says it charged — what the panel offers to
 *  undo, and zero once it has been. */
export function dialDebt(draws: DrawRec[]): number {
  let n = 0;
  for (const d of draws) if (d.t < DIAL_ERA_END) n += d.c;
  return n;
}

/** THE RECEIPT. One draw appended one record carrying the price it was charged,
 *  so the spend is the fold — no boost, rank or future release may change it. */
export function spentOnDraws(draws: DrawRec[]): number {
  let n = 0;
  for (const d of draws) n += d.c;
  return n;
}

/** Bought or won — the one set every ownership question is asked of. Potions
 *  are spent, never owned. */
export function ownedSet(unlocked: string[], draws: DrawRec[]): Set<string> {
  const s = new Set(unlocked);
  for (const d of draws) if (isPart(d.k)) s.add(d.k);
  return s;
}

/** How many of one key the player holds. A shop purchase counts as a copy. */
export function copiesOf(draws: DrawRec[], unlocked: string[], k: string): number {
  let n = unlocked.includes(k) ? 1 : 0;
  for (const d of draws) if (d.k === k) n += 1;
  return n;
}

/** Draws since the last 5★. `draws` is K-sorted and K is `t`-first, so the
 *  fold is chronological and both devices get the same answer. */
export function sinceFive(draws: DrawRec[]): number {
  let n = 0;
  for (const d of draws) n = rarityOf(d.k) === "five" ? 0 : n + 1;
  return n;
}

export function toPity(draws: DrawRec[]): number {
  return Math.max(0, PITY_AT - 1 - sinceFive(draws));
}

/** Draws since the last 4★-or-better. */
export function sinceFour(draws: DrawRec[]): number {
  let n = 0;
  for (const d of draws) n = rarityOf(d.k) === "three" ? n + 1 : 0;
  return n;
}

export function toFourFloor(draws: DrawRec[]): number {
  return Math.max(0, FOUR_FLOOR - 1 - sinceFour(draws));
}

/** Every charge of a kind the player has ever drawn, in order. */
export function chargesOf(draws: DrawRec[], kind: "short" | "rest"): number {
  let n = 0;
  for (const d of draws) {
    const b = BOOSTS[d.k];
    if (b && b.kind === kind) n += b.n;
  }
  return n;
}

/** Glimmers the potions have paid over all time. A fold, so it can never
 *  double-pay however many times the log is merged. */
export function potionGlimmers(draws: DrawRec[]): number {
  let n = 0;
  for (const d of draws) {
    const b = BOOSTS[d.k];
    if (b && b.kind === "glim") n += b.n;
  }
  return n;
}

/** XP a potion has paid out over all time — derived beside the banked scalar
 *  rather than added into it, so it can never double-pay. */
export function potionXp(draws: DrawRec[]): number {
  let n = 0;
  for (const d of draws) {
    const b = BOOSTS[d.k];
    if (b && b.kind === "xp") n += b.n;
  }
  return n;
}

/* ---- the roll ------------------------------------------------------------ */

export interface Draw {
  banner: BannerId;
  key: string;
  rarity: Rarity;
  /** True only when the guarantee, not the roll, produced this 5★. */
  guaranteed: boolean;
  /** Copies held BEFORE this one — 0 means it is new. */
  copies: number;
  /** Glimmers this copy paid because its slot was already fully refined. */
  rebate: number;
}

/** Deterministic RNG so the tests can pin an exact sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The tier of one draw: the 5★ ramp first, then the rest of the bag in the
 *  published proportions, then the 4★ floor. */
function tierAt(rng: () => number, since: number, sinceF: number): { tier: Rarity; guaranteed: boolean } {
  const gold = fivePct(since);
  if (rng() * 100 < gold) return { tier: "five", guaranteed: gold >= 100 };
  let tier: Rarity = rng() * (WEIGHTS.three + WEIGHTS.four) < WEIGHTS.three ? "three" : "four";
  if (tier === "three" && sinceF + 1 >= FOUR_FLOOR) tier = "four";
  return { tier, guaranteed: false };
}

/**
 * One draw. It ALWAYS returns something — the pool can no longer exhaust, which
 * is what let the slide table, the null return and every "banner complete" gate
 * be deleted outright.
 *
 * `seen` is unlocked ∪ every key ever drawn. `since` and `sinceR` are the two
 * counters (sinceLegendary, sinceRare); `path` is the Legendary the player is
 * drawing for, if they named one.
 */
export function roll(
  rng: () => number,
  b: Banner,
  seen: Set<string>,
  since: number,
  sinceF = 0,
  path: string | null = null,
): Draw {
  const { tier, guaranteed } = tierAt(rng, since, sinceF);

  // A potion is never 5★, so the guarantee ALWAYS hands over a part.
  // Structural, not a special case.
  if (BOOST_SHARE[tier] > 0 && rng() < BOOST_SHARE[tier]) {
    const bag = potionsAt(tier);
    return { banner: b.id, key: bag[(rng() * bag.length) | 0], rarity: tier, guaranteed: false, copies: 0, rebate: 0 };
  }

  // NEW FIRST, per tier. While this shelf still holds something never seen,
  // that is what you get; once the whole shelf has been seen it all goes back
  // in the bag and a copy refines the slot instead.
  const shelf = tierOf(b, tier);
  const fresh = shelf.filter((k) => !seen.has(k));

  // THE PATH. The player named the 5★ they are drawing for: the guarantee
  // hands it over, and a lucky 5★ before then is it half the time. WuWa's
  // Beginner's Choice and Genshin's Epitomized Path with the Fate Points set
  // to zero — there is no loss state to carry, and nothing to lose.
  if (tier === "five" && path && fresh.includes(path) && (guaranteed || rng() < 0.5)) {
    return { banner: b.id, key: path, rarity: tier, guaranteed, copies: 0, rebate: 0 };
  }

  const bag = fresh.length > 0 ? fresh : shelf;
  return { banner: b.id, key: bag[(rng() * bag.length) | 0], rarity: tier, guaranteed, copies: 0, rebate: 0 };
}

/** Advance the ladder given what a draw produced. What sinceLegendary folds. */
export function advance(since: number, got: Rarity): number {
  return got === "five" ? 0 : since + 1;
}

/* ---- the store ----------------------------------------------------------- */

export interface GachaState {
  /** Every draw the Hatchery has made, canonical: one record per id, K-sorted. */
  draws: DrawRec[];
  /** day -> refine points worn while practising that day, 0…REFINE_CAP.
   *  Empty for every player who owns no spare parts. */
  worn: Record<string, number>;
  /**
   * The best lower bound on lifetime earnings any device has computed.
   *
   * It exists because the earn side is a ROLLING WINDOW while spend is
   * PERMANENT: day buckets prune at 800 days and the account mirror carries 60,
   * so without this a fresh install restores a couple of months of earnings
   * against a full-lifetime draw ledger and derives a purse of exactly zero, for
   * ever. Written only as max(cur, fold), never as an addition, so it cannot
   * double-pay — there is no "have I credited this yet" to get wrong.
   */
  earnedHigh: number;
  /** Days the app was opened, as day keys. The daily reward is paid off this
   *  set (glimmers.openGlimmers). A set, so it unions like the draws do. */
  opened: string[];
  /**
   * The reset epoch. Everything else in here only ever GROWS under merge —
   * that is what makes two devices converge — which also means a local wipe
   * is undone the moment the server's copy is unioned back in. So a reset does
   * not delete; it starts a new generation. On merge the higher generation
   * wins outright and the lower one's fields are dropped, so a wipe on one
   * device is a wipe everywhere. Lexicographic on gen, then the field join:
   * still idempotent, commutative and associative.
   */
  gen: number;
  /** The Legendary the player is drawing for, or null. A preference, not a
   *  record: the local one wins on merge. */
  path: string | null;
}

export function emptyGacha(): GachaState {
  return { draws: [], worn: {}, earnedHigh: 0, opened: [], gen: 0, path: null };
}

function dayList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x)))].sort();
}

const LEGACY_T = "0000-01-01T00:00:00.000Z";
/**
 * A v2 draw costs NOTHING on migration.
 *
 * v2 predates glimmers being the pull currency: its draws were paid in stars
 * or made with the testing dial, so no glimmers were ever spent on them.
 * Charging 160 each on migration invented a debt out of nothing — a tester
 * with eight old parts opened the new build owing 1,280 glimmers against a
 * 130-glimmer welcome, and the purse clamped to zero for ever. The parts stay
 * owned; the receipt is empty.
 */
const LEGACY_COST = 0;

/**
 * v2 stored `won` as a SET of bare keys, so one entry IS one draw.
 *
 * The id is derived from the KEY rather than from an index or a random value:
 * `L:crown` is the same string on every device, so re-adopting the same legacy
 * array twice is a no-op. Index-derived ids would collide non-commutatively
 * between two devices whose arrays differ in order — and they do differ, since
 * hydrate concatenates local-first. The cost is that legacy draws sort
 * alphabetically among themselves, so the pity fold over pre-migration history
 * is approximate; it self-heals at the next legendary.
 */
function fromV2(won: unknown): DrawRec[] {
  if (!Array.isArray(won)) return [];
  const seen = new Set<string>();
  const out: DrawRec[] = [];
  for (const x of won) {
    if (typeof x !== "string" || !isPart(x) || seen.has(x)) continue;
    seen.add(x);
    out.push({ i: `L:${x}`, k: x, t: LEGACY_T, d: "", c: LEGACY_COST });
  }
  return out;
}

function clampWorn(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [d, n] of Object.entries(v as Record<string, unknown>)) {
    if (typeof n === "number" && Number.isFinite(n) && n > 0) out[d] = Math.min(9, Math.round(n));
  }
  return out;
}

export function normalizeGacha(data: unknown): GachaState {
  const d = (Array.isArray(data) ? { won: data } : (data ?? {})) as Record<string, unknown>;
  const legacy = fromV2(d.won);
  const fresh = Array.isArray(d.draws) ? (d.draws as unknown[]).filter(isDrawRec) : [];
  return {
    draws: mergeDraws(fresh as DrawRec[], legacy),
    worn: clampWorn(d.worn),
    earnedHigh: typeof d.earnedHigh === "number" && Number.isFinite(d.earnedHigh) ? Math.max(0, d.earnedHigh) : 0,
    opened: dayList(d.opened),
    gen: typeof d.gen === "number" && Number.isFinite(d.gen) ? Math.max(0, Math.floor(d.gen)) : 0,
    path: typeof d.path === "string" && isPart(d.path) ? d.path : null,
  };
}

export function mergeGacha(a: GachaState, b: GachaState): GachaState {
  // a newer generation wins wholesale — that is what a reset means
  if (a.gen !== b.gen) return a.gen > b.gen ? a : b;
  const worn = { ...a.worn };
  for (const [d, n] of Object.entries(b.worn)) worn[d] = Math.max(worn[d] ?? 0, n);
  return {
    draws: mergeDraws(a.draws, b.draws),
    worn,
    earnedHigh: Math.max(a.earnedHigh, b.earnedHigh),
    opened: dayList([...a.opened, ...b.opened]),
    gen: a.gen,
    path: a.path ?? b.path,
  };
}

function safeParse(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function load(): GachaState {
  if (!canStore()) return emptyGacha();
  let state = emptyGacha();
  try {
    state = normalizeGacha(safeParse(localStorage.getItem(scopedKey(KEY))));
  } catch {
    /* in-memory only */
  }
  // v2's own bucket is adopted, not discarded — it holds real draws.
  try {
    const v2 = safeParse(localStorage.getItem(scopedKey("tentacle.deep.gacha.v2")));
    if (v2) state = mergeGacha(state, normalizeGacha(v2));
  } catch {
    /* ignore */
  }
  for (const k of KEY_OLD) {
    try {
      localStorage.removeItem(scopedKey(k));
    } catch {
      /* ignore */
    }
  }
  return state;
}

function save(s: GachaState): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(s));
  } catch {
    /* in-memory only */
  }
}

/** Ids are minted with a run-local index because grant writes several records
 *  in one call and Date.now() is clamped in some WebViews, so they can share a
 *  millisecond. A collision INSIDE one run would swallow a prize the child just
 *  watched land — the only user-visible direction. */
function newId(i: number): string {
  let base: string;
  try {
    base = crypto.randomUUID();
  } catch {
    base = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  }
  return `${base}-${i.toString(36)}`;
}

interface GachaStore extends GachaState {
  /** One write for a whole run. `day` is the drawing device's local day. */
  grant: (keys: string[], day: string, cost: number) => DrawRec[];
  /** Today was practised wearing this many refine points. Only ever raises. */
  markWorn: (day: string, points: number) => void;
  /** Raise the earned floor. Never lowered, never written from the preview. */
  bumpEarned: (n: number) => void;
  /** Today was opened. Idempotent. */
  markOpened: (day: string) => void;
  /** Name the Legendary being drawn for, or clear it. */
  setPath: (key: string | null) => void;
  /** Testing: forget every draw, every worn day, the floor and the opened days. */
  reset: () => void;
  /**
   * Testing: clear the debt the dial ran up, keeping the collection.
   *
   * The one sanctioned rewrite of a minted record, and it is a rewrite DOWN.
   * Draws funded by the preview dial used to be stamped at the full PULL_COST
   * (fixed in useHatchery.drawRun), and because the log is permanent that debt
   * is charged to the real purse for ever once the dial is put away — a tester
   * who pulled a few times reads zero glimmers no matter how much they
   * practise. There is no way to tell those records apart after the fact, so
   * the repair is the v2 migration's, scoped to DIAL_ERA_END: those receipts go
   * to nothing, the parts stay owned, and honest spending under this build is
   * never handed back.
   *
   * It survives sync without any special case. K sorts on `c` as a string, so
   * "0" precedes "150", and mergeDraws keeps the K-minimum — the cleared
   * record wins against the copy the server and every other device still hold.
   */
  forgive: () => void;
  hydrate: (s: GachaState) => void;
}

export const useGacha = create<GachaStore>((set, get) => ({
  ...load(),
  grant: (keys, day, cost) => {
    if (keys.length === 0) return [];
    const cur = get().draws;
    // clamped on MINT only — never on merge, which would make the output depend
    // on input order and break commutativity
    const last = cur.length > 0 ? Date.parse(cur[cur.length - 1].t) : 0;
    const at = Math.max(Date.now(), Number.isFinite(last) ? last + 1 : 0);
    const made = keys.map((k, i) => ({
      i: newId(i),
      k,
      t: new Date(at + i).toISOString(),
      d: day,
      c: cost,
    }));
    const next = { ...get(), draws: mergeDraws(cur, made) };
    save(next);
    set(next);
    return made;
  },
  markWorn: (day, points) => {
    const cur = get();
    if (points <= 0 || (cur.worn[day] ?? 0) >= points) return;
    const next = { ...cur, worn: { ...cur.worn, [day]: points } };
    save(next);
    set(next);
  },
  bumpEarned: (n) => {
    const cur = get();
    if (!(n > cur.earnedHigh)) return;
    const next = { ...cur, earnedHigh: n };
    save(next);
    set(next);
  },
  markOpened: (day) => {
    const cur = get();
    if (cur.opened.includes(day)) return;
    const next = { ...cur, opened: dayList([...cur.opened, day]) };
    save(next);
    set(next);
  },
  setPath: (key) => {
    const next = { ...get(), path: key };
    save(next);
    set(next);
  },
  reset: () => {
    // a new generation, not an empty one: an empty state would merge to
    // exactly what the server still holds
    const next = { ...emptyGacha(), gen: get().gen + 1 };
    save(next);
    set(next);
  },
  forgive: () => {
    const cur = get();
    if (dialDebt(cur.draws) === 0) return;
    const next = {
      ...cur,
      draws: cur.draws.map((d) => (d.c !== 0 && d.t < DIAL_ERA_END ? { ...d, c: 0 } : d)),
    };
    save(next);
    set(next);
  },
  hydrate: (incoming) => {
    const next = mergeGacha(get(), incoming);
    save(next);
    set(next);
  },
}));

accountScope.register({
  reload: () => useGacha.setState(load()),
  absorbAnon: (readAnon) => {
    if (useGacha.getState().draws.length > 0) return;
    const anon = normalizeGacha(safeParse(readAnon(KEY)));
    if (anon.draws.length === 0) return;
    save(anon);
    useGacha.setState(anon);
  },
});
