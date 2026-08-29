/**
 * The Hatchery's door — a rail of banners, the one it is showing, and the draw.
 *
 * PARED BACK TO 17 WORDS from 47, on the principle that a number, a chip or a
 * bar says it better than a sentence. What went: a kicker repeating the title,
 * two blurbs restating in prose the membership rule the pool already computes,
 * a caption on chips that caption themselves, a 15-word rule that only ever
 * appeared when the buttons were visibly disabled, and 57 words of odds-and-
 * policy paragraph — replaced by a table that publishes FIVE facts the prose
 * never did.
 *
 * Every published number is still GENERATED from the tables the roll uses: the
 * odds from WEIGHTS, the potion share from BOOST_SHARE, the guarantee from
 * PITY_AT, the refine rungs from SPARE_AT, the cap from REFINE_CAP. A
 * percentage typed into prose beside a table it does not read is the one
 * indefensible bug in a design like this.
 *
 * Four things stay legible at any word budget, because the audience includes
 * minors: "Guaranteed", the four percentages, the pity number, and "No money,
 * ever."
 */
import { RARITIES, WEIGHTS, PITY_AT, type Rarity } from "./gacha.ts";
import { BOOST_SHARE } from "./boosts.ts";
import { DAILY, DAILY_AT_MIN } from "./glimmers.ts";
import { REFINE_CAP, SPARE_AT } from "./refine.ts";
import egg from "./img/egg.webp";
import { LOOK } from "./HatcheryRun.tsx";
import { prizeOf } from "./prize.ts";
import { BANNERS, BANNER_IDS, crown, type BannerId } from "./banners.ts";
import { useHatchery } from "./useHatchery.ts";
import { tapLight } from "../../ui/haptics.ts";
import type { Draw } from "./gacha.ts";

const TIER_ORDER: Rarity[] = ["legendary", "epic", "rare", "common"];

/** The face a banner wears in the rail — its rarest piece. */
function signature(id: BannerId): string {
  return crown(BANNERS[id])[0];
}

/** "Eyes · Cheeks · Hats" — generated from the pool, never typed, so it can
 *  never drift from what the banner actually holds. */
function slotTag(id: BannerId): string {
  return [...new Set(BANNERS[id].pool.map((k) => prizeOf(k).slot))].slice(0, 3).join(" · ");
}

/** About 1 in N draws is a potion, folded from the two tables that decide it. */
function potionOdds(): number {
  let p = 0;
  for (const r of RARITIES) p += (WEIGHTS[r] / 100) * BOOST_SHARE[r];
  return Math.round(1 / p);
}

function Thumb({ k }: { k: string }) {
  const p = prizeOf(k);
  return p.thumb ? (
    <img src={p.thumb} alt="" aria-hidden="true" />
  ) : (
    <span className="hx-swatch" style={{ background: p.swatch ?? "#888" }} aria-hidden="true" />
  );
}

export function HatcheryDoor({
  banner,
  onBanner,
  onRun,
}: {
  banner: BannerId;
  onBanner: (id: BannerId) => void;
  onRun: (draws: Draw[]) => void;
}) {
  const h = useHatchery(banner);

  const go = (draws: Draw[]) => {
    if (draws.length === 0) return;
    tapLight();
    onRun(draws);
  };

  const chips = TIER_ORDER.filter((r) => h.left[r] > 0);
  const short = h.glimmers < h.cost;

  return (
    <div className="hxb">
      <div className="hxb-top">
        {/* the deficit is what a stuck player wants; the disabled buttons say
            the rest, so there is no sentence here */}
        <span className="hxb-purse">
          <span aria-hidden="true">✦</span> {h.glimmers}
          {short && <em> / {h.cost}</em>}
        </span>
      </div>
      <h1 className="hxb-h1">The Hatchery</h1>

      <div className="hxb-body">
        <div className="hxb-rail" role="tablist" aria-label="Banner" aria-orientation="vertical">
          {BANNER_IDS.map((id, i) => (
            <button
              key={id}
              role="tab"
              id={`hx-tab-${id}`}
              aria-selected={banner === id}
              aria-controls="hx-panel"
              tabIndex={banner === id ? 0 : -1}
              className={`hxb-tile ${banner === id ? "is-on" : ""}`}
              style={{ ["--hx-banner" as string]: BANNERS[id].accent }}
              onKeyDown={(e) => {
                const n = BANNER_IDS.length;
                if (e.key === "ArrowDown") onBanner(BANNER_IDS[(i + 1) % n]);
                else if (e.key === "ArrowUp") onBanner(BANNER_IDS[(i - 1 + n) % n]);
                else if (e.key === "Home") onBanner(BANNER_IDS[0]);
                else if (e.key === "End") onBanner(BANNER_IDS[n - 1]);
                else return;
                e.preventDefault();
              }}
              onClick={() => onBanner(id)}
            >
              <Thumb k={signature(id)} />
              <span className="hxb-tile-name">{BANNERS[id].name.replace(/^The /, "")}</span>
            </button>
          ))}
        </div>

        <div className="hxb-main" id="hx-panel" role="tabpanel" aria-labelledby={`hx-tab-${banner}`}>
          <div className="hxb-art" style={{ ["--hx-banner" as string]: h.banner.accent }}>
            <img className="hxb-egg" src={egg} alt="" aria-hidden="true" />
            <div className="hxb-titles">
              <h2 className="hxb-name">{h.banner.name}</h2>
              {/* the membership rule, computed rather than restated in prose */}
              <p className="hxb-slots">{slotTag(banner)}</p>
            </div>
          </div>

          <div className="hxb-row">
            <ul className="hxb-featured" aria-label="The best of this banner">
              {h.crown.map((c) => (
                <li
                  key={c.key}
                  className={`hxb-feat ${c.owned ? "is-owned" : ""}`}
                  aria-label={`${prizeOf(c.key).name}${c.owned ? " — yours" : ""}`}
                >
                  <Thumb k={c.key} />
                </li>
              ))}
            </ul>
            <span className="hxb-count">
              {h.found}/{h.total}
            </span>
          </div>

          {/* chips caption themselves; a fully-seen tier simply drops out */}
          <ul className="hxb-chips" aria-label="Still in the water">
            {chips.length === 0 ? (
              <li className="hxb-chip is-done">Complete</li>
            ) : (
              chips.map((r) => (
                <li key={r} className="hxb-chip" style={{ ["--hx-color" as string]: LOOK[r].color }}>
                  {h.left[r]} {LOOK[r].label}
                </li>
              ))
            )}
          </ul>

          {/* the bar never unmounts and its row keeps a fixed height, so the
              draw buttons cannot jump under a thumb mid-session */}
          <div className="hxb-pity-row">
            <div className="hxb-pity-bar" aria-hidden="true">
              <span style={{ width: `${100 * (1 - h.toPity / PITY_AT)}%` }} />
            </div>
            <span className="hxb-pity">
              {h.toPity === 0 ? "Guaranteed next" : `Guaranteed in ${h.toPity}`}
            </span>
          </div>
        </div>
      </div>

      <div className="hxb-actions">
        <button className="hxb-draw" disabled={!h.canPull} onClick={() => go(h.pull())}>
          <span className="hxb-draw-n">Draw</span>
          <span className="hxb-draw-cost">{h.cost}</span>
        </button>
        <button className="hxb-draw is-ten" disabled={!h.canPullMulti} onClick={() => go(h.pullMulti())}>
          <span className="hxb-draw-n">Draw ×{h.multi}</span>
          <span className="hxb-draw-cost">{h.multiCost}</span>
        </button>
      </div>

      <details className="hxb-odds">
        <summary>Odds</summary>
        <table className="hxb-odds-table">
          <tbody>
            {[...RARITIES].reverse().map((r) => (
              <tr key={r}>
                <td>{LOOK[r].label}</td>
                <td>{WEIGHTS[r]}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>New parts first, then copies.</p>
        <p>Potions: about 1 in {potionOdds()}.</p>
        <p>Guaranteed Legendary every {PITY_AT}.</p>
        <p>Copies refine your gear: {SPARE_AT.join(" · ")}.</p>
        <p>
          Wear refined gear: +{REFINE_CAP} ✦ a day, at most.
        </p>
        <p>Practice only. No money, ever.</p>
        <p>
          {DAILY_AT_MIN} minutes = {DAILY} ✦.
        </p>
      </details>
    </div>
  );
}
