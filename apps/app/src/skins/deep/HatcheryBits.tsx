/**
 * The small pieces the door, the sheets and the reveal all draw with.
 *
 * Kept out of HatcheryRun so the door does not import a 700-line timeline for
 * a star glyph, and out of prize.ts so that module stays free of JSX.
 */
import { RARITIES, type Rarity } from "./gacha.ts";
import { isBoost } from "./boosts.ts";
import { prizeOf } from "./prize.ts";

export const RANK: Record<Rarity, number> = { common: 0, rare: 1, epic: 2, legendary: 3 };
/** Rarest first — the order a results grid and a rates sheet read in. */
export const TIER_ORDER: Rarity[] = [...RARITIES].reverse();

/**
 * The star stamp. One sparkle per rung — ✦, to rhyme with the purse — so the
 * ladder reads Common ✦ … Legendary ✦✦✦✦ the way 3★/4★/5★ does. With `stamp`
 * on, the stars land one at a time, 70ms apart; a Common still stamps its one,
 * with the same tick, because consistency is what makes the fourth feel earned.
 */
export function Stars({ rarity, stamp = false }: { rarity: Rarity; stamp?: boolean }) {
  const n = RANK[rarity] + 1;
  return (
    <span className={`hx-stars${stamp ? " is-stamp" : ""}`} role="img" aria-label={`${n} of 4 stars`}>
      {Array.from({ length: n }, (_, i) => (
        <i key={i} style={{ animationDelay: `${i * 70}ms` }} aria-hidden="true">
          ✦
        </i>
      ))}
    </span>
  );
}

/**
 * A picture of a pool key at whatever size its container gives it: a part's
 * cutout, a colourway's swatch, or — for a potion, which has no sprite — a
 * flask drawn in CSS and tinted by the tier colour the parent sets. Three
 * silhouettes, so a child learns "that is the other kind of prize" without a
 * new layout.
 */
export function Art({ k, className = "" }: { k: string; className?: string }) {
  const p = prizeOf(k);
  if (isBoost(k)) {
    return (
      <span className={`hx-flask ${className}`} aria-hidden="true">
        <i />
      </span>
    );
  }
  if (p.thumb) return <img className={className} src={p.thumb} alt="" aria-hidden="true" />;
  return <span className={`hx-swatch ${className}`} style={{ background: p.swatch ?? "#888" }} aria-hidden="true" />;
}
