/**
 * Potions — the consumable half of the Hatchery's pool.
 *
 * A potion has no price, so unlike an accessory it carries its own rarity.
 * `rarityOf` MUST consult this table before priceOf, or priceOf's `?? 0`
 * degrades every potion to "common", sinceLegendary never resets, and the
 * guarantee fires every twelve draws for ever — an economy break with no crash
 * and no failing test.
 *
 * NO POTION IS 5★, and that is structural rather than a special case: it is
 * what makes the 5★ guarantee always hand over a PART. A consumable resolving
 * a twenty-five-draw counter after a nine-second cinematic is exactly the
 * letdown the counter exists to prevent.
 *
 * THE REFUSALS THAT SHAPE THIS TABLE:
 *   · A glimmer potion pays less than a draw costs, so no potion can fund the
 *     draw that produced it. Every glimmer still traces back to a day the child
 *     practised for that draw.
 *   · No wall-clock window, ever. Charges are counted in PRACTICE DAYS and wait
 *     for ever, so a potion cannot expire while a child is at school, ill, or
 *     on holiday.
 *   · No draw discount and no free draw. A self-funding draw is the mechanic
 *     that makes a gacha compulsive.
 *   · No potion touches odds, pity or luck.
 *
 * WHY "SHORT DAY" AND NOT "THE DAILY GIFT COMES SOONER". There is no daily
 * gift, no claim button and no cooldown anywhere in this app — a stated refusal
 * (glimmers.ts, gacha.ts). The only "reach this and the day pays" gate is
 * DAILY_AT_MIN. Building a claim timer purely to have something to shorten
 * would invent the very mechanic those files refuse.
 */
import type { Rarity } from "./gacha.ts";

export type BoostKind = "short" | "rest" | "xp" | "glim";

export interface Boost {
  name: string;
  /** Never "five" — see the header. */
  rarity: Rarity;
  kind: BoostKind;
  /** short/rest: charges, counted in practice days. xp and glim: paid once, at the draw. */
  n: number;
  /** One line, rendered on the card. Generated from the row, never typed twice. */
  blurb: string;
}

export const BOOSTS: Record<string, Boost> = {
  "potion:driftTea": {
    name: "Drift Tea",
    rarity: "three",
    kind: "short",
    n: 1,
    blurb: "1 short day",
  },
  "potion:sparkTea": {
    name: "Spark Tea",
    rarity: "three",
    kind: "xp",
    n: 40,
    blurb: "+40 XP",
  },
  "potion:tideCharm": {
    name: "Tide Charm",
    rarity: "four",
    kind: "short",
    n: 3,
    blurb: "3 short days",
  },
  "potion:inkBrew": {
    name: "Ink Brew",
    rarity: "four",
    kind: "xp",
    n: 120,
    blurb: "+120 XP",
  },
  "potion:restShell": {
    name: "Rest Shell",
    rarity: "four",
    kind: "rest",
    n: 1,
    blurb: "1 rest day",
  },
  "potion:sunPearl": {
    name: "Sun Pearl",
    rarity: "four",
    kind: "short",
    n: 6,
    blurb: "6 short days",
  },
  "potion:moonPearl": {
    name: "Moon Pearl",
    rarity: "four",
    kind: "xp",
    n: 400,
    blurb: "+400 XP",
  },
  "potion:anchor": {
    name: "Anchor",
    rarity: "four",
    kind: "rest",
    n: 3,
    blurb: "3 rest days",
  },
  // The glimmer potions. Each pays less than a draw costs — less, even, than a
  // draw at the bundle rate (MULTI_UNIT) — so no potion can ever fund the draw
  // that produced it: the rebate is real but bounded, and every glimmer still
  // traces back to a day the child practised for the draw.
  "potion:glimmerVial": {
    name: "Glimmer Vial",
    rarity: "three",
    kind: "glim",
    n: 25,
    blurb: "+25 ✦",
  },
  "potion:glimmerFlask": {
    name: "Glimmer Flask",
    rarity: "four",
    kind: "glim",
    n: 60,
    blurb: "+60 ✦",
  },
  "potion:glimmerJar": {
    name: "Glimmer Jar",
    rarity: "four",
    kind: "glim",
    n: 120,
    blurb: "+120 ✦",
  },
};

export const isBoost = (k: string): boolean => k in BOOSTS;

/** How often a draw of a given tier hands over a potion rather than a part.
 *  Legendary is zero, which is what makes the guarantee structural. */
export const BOOST_SHARE: Record<Rarity, number> = {
  three: 0.3,
  // low on purpose: the 4★ is the tier the every-five guarantee hands over, and
  // a guarantee that pays a potion is a guarantee that pays nothing to wear
  four: 0.12,
  five: 0,
};

export function potionsAt(r: Rarity): string[] {
  return Object.keys(BOOSTS).filter((k) => BOOSTS[k].rarity === r);
}

/**
 * A day in [SHORT_MIN, DAILY_AT_MIN) is what a short charge rescues — a day
 * that would otherwise pay nothing.
 *
 * The floor is why the item cannot make a child practise less. A day heading
 * for fifteen minutes never needs a charge, so there is no reason to stop at
 * ten; and deliberately stopping at twelve earns the same twenty glimmers as
 * fifteen while ALSO burning a charge. Farming is strictly worse than simply
 * practising, so the incentive is inverted rather than merely bounded. What is
 * left is what the item is for: the day the lesson ran long, the day they were
 * ill, the day they got twelve minutes in before dinner.
 */
export const SHORT_MIN = 10;
