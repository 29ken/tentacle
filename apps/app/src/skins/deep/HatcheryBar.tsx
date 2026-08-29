/**
 * The way into the Hatchery, on the home screen, sized like the thing it is.
 *
 * The draw is now the ONLY way to an accessory, so it is not an icon in a
 * corner and it is not behind another screen. It sits directly under the tools
 * with the purse on it and the run's own contents shown as art — the two things
 * a player wants to know before tapping: can I draw, and what is still in there.
 *
 * The items shown are the CURRENT contents, not a fixed poster: the eight best
 * pieces neither banner has handed over yet, dimmed as they are collected. It
 * empties as the player fills their collection, which is the honest version of
 * a splash image.
 */
import { BANNERS, BANNER_IDS, crown, remaining } from "./banners.ts";
import { ownedSet, useGacha } from "./gacha.ts";
import { PULL_COST, useGlimmers } from "./glimmers.ts";
import { prizeOf } from "./prize.ts";
import { useGlimmerBalance } from "./useGlimmerBalance.ts";

/** How many pieces of art the bar has room for. */
const SHOWN = 6;

export function HatcheryBar({ onOpen }: { onOpen: () => void }) {
  const balance = useGlimmerBalance();
  const unlocked = useGlimmers((s) => s.unlocked);
  const won = useGacha((s) => s.won);
  const owned = ownedSet(unlocked, won);

  // the best of what is still in the water, across both banners
  const left = BANNER_IDS.flatMap((id) => remaining(BANNERS[id], owned));
  const best = BANNER_IDS.flatMap((id) => crown(BANNERS[id]))
    .filter((k) => !owned.has(k))
    .slice(0, SHOWN);
  const show = best.length > 0 ? best : left.slice(0, SHOWN);
  const draws = Math.floor(balance / PULL_COST);
  const done = left.length === 0;

  return (
    <button className="sk-hatchery-bar" onClick={onOpen} aria-label="Open the Hatchery">
      <span className="sk-hatchery-head">
        <span className="sk-hatchery-title">The Hatchery</span>
        <span className="sk-hatchery-sub">
          {done
            ? "Every part is yours"
            : draws > 0
              ? `${draws} draw${draws === 1 ? "" : "s"} ready · ${left.length} left in the water`
              : `${left.length} still in the water`}
        </span>
      </span>

      {show.length > 0 && (
        <span className="sk-hatchery-art" aria-hidden="true">
          {show.map((k) => {
            const p = prizeOf(k);
            return p.thumb ? (
              <img key={k} src={p.thumb} alt="" />
            ) : (
              <i key={k} className="sk-hatchery-swatch" style={{ background: p.swatch ?? "#888" }} />
            );
          })}
        </span>
      )}

      <span className="sk-hatchery-purse">
        <i aria-hidden="true">✦</i>
        {balance}
      </span>
    </button>
  );
}
