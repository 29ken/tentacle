/**
 * The small pieces the door, the sheets and the reveal all draw with.
 *
 * Kept out of HatcheryRun so the door does not import a 700-line timeline for
 * a star glyph, and out of prize.ts so that module stays free of JSX.
 */
import { RARITIES, type Rarity } from "./gacha.ts";
import { isBoost } from "./boosts.ts";
import { prizeOf } from "./prize.ts";
import { useTf } from "../../i18n.ts";

export const RANK: Record<Rarity, number> = { three: 0, four: 1, five: 2 };
/** How many stars a tier draws. The names ARE the counts. */
export const STARS: Record<Rarity, number> = { three: 3, four: 4, five: 5 };
/** Rarest first — the order a results grid and a rates sheet read in. */
export const TIER_ORDER: Rarity[] = [...RARITIES].reverse();

/**
 * The star stamp — three, four or five sparkles. ✦ rather than ★, to rhyme
 * with the purse, but the count is the tier's own name.
 *
 * With `stamp` on they land one at a time, 110ms apart, and the LAST one of a
 * 5★ lands late and hard: the four before it are a countdown to it. A 3★
 * stamps its three with the same tick, because a ceremony that only happens
 * for the good ones teaches the child to dread the others.
 */
export function Stars({ rarity, stamp = false }: { rarity: Rarity; stamp?: boolean }) {
  const tf = useTf();
  const n = STARS[rarity];
  return (
    <span className={`hx-stars${stamp ? " is-stamp" : ""} is-${rarity}`} role="img" aria-label={tf("{n} stars", { n })}>
      {Array.from({ length: n }, (_, i) => (
        <i key={i} style={{ animationDelay: `${i * 110 + (i === n - 1 && n === 5 ? 260 : 0)}ms` }} aria-hidden="true">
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
