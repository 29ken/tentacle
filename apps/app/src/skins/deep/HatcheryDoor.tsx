/**
 * The Hatchery's door, as a banner screen.
 *
 * Laid out like the gacha screens it is answering to: a rail of banners down
 * the left, the chosen one filling the rest with its name and what it is
 * holding, and the two draw buttons big along the bottom. Adapted to a portrait
 * phone rather than copied — the rail is two tall tiles, not eight.
 *
 * Every published number is GENERATED from the tables the roll actually uses:
 * the odds legend renders from WEIGHTS, the counts from remainingByTier. A
 * percentage typed into prose beside a table it does not read is the one
 * indefensible bug in a design like this, so there is no prose number.
 *
 * "Still in the water" is the honest replacement for a rate-up. It is strictly
 * more information than any percentage, it sharpens as the collection fills,
 * and the crown is either still in there or it is not.
 */
import { RARITIES, WEIGHTS, PITY_AT, type Rarity } from "./gacha.ts";
import egg from "./img/egg.webp";
import { LOOK } from "./HatcheryRun.tsx";
import { prizeOf } from "./prize.ts";
import { BANNERS, BANNER_IDS, crown, type BannerId } from "./banners.ts";
import { useHatchery } from "./useHatchery.ts";
import { tapLight } from "../../ui/haptics.ts";
import type { Draw } from "./gacha.ts";

const TIER_ORDER: Rarity[] = ["legendary", "epic", "rare", "common"];

/** "4 Legendary · 3 Epic · 2 Rare" — zeroes omitted, because a shelf that is
 *  empty is said once, in the pity line, not four times here. */
function leftLine(left: Record<Rarity, number>): string {
  return TIER_ORDER.filter((r) => left[r] > 0)
    .map((r) => `${left[r]} ${LOOK[r].label}`)
    .join(" · ");
}

/** The face a banner wears in the rail — its rarest piece. */
function signature(id: BannerId): string {
  return crown(BANNERS[id])[0];
}

function Thumb({ k, className = "" }: { k: string; className?: string }) {
  const p = prizeOf(k);
  return p.thumb ? (
    <img className={className} src={p.thumb} alt="" aria-hidden="true" />
  ) : (
    <span className={`hx-swatch ${className}`} style={{ background: p.swatch ?? "#888" }} aria-hidden="true" />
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

  const odds = RARITIES.filter((r) => r !== "common")
    .reverse()
    .map((r) => `${LOOK[r].label} ${WEIGHTS[r]}%`)
    .join(" · ");

  return (
    <div className="hxb">
      {/* the purse, where a gacha screen puts it */}
      <div className="hxb-top">
        <span className="hxb-purse">
          <span aria-hidden="true">✦</span> {h.glimmers}
        </span>
      </div>

      <div className="hxb-body">
        {/* the rail */}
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

        {/* the chosen banner */}
        <div className="hxb-main" id="hx-panel" role="tabpanel" aria-labelledby={`hx-tab-${banner}`}>
          <div className="hxb-art" style={{ ["--hx-banner" as string]: h.banner.accent }}>
            <img className="hxb-egg" src={egg} alt="" aria-hidden="true" />
            <div className="hxb-titles">
              <span className="hxb-kicker">Limited to what the water holds</span>
              <h2 className="hxb-name">{h.banner.name}</h2>
              <p className="hxb-blurb">{h.banner.blurb}</p>
            </div>
          </div>

          <p className="hxb-progress">
            {h.found} of {h.total} found
          </p>

          {/* what is featured — the eight at the top of this banner */}
          <ul className="hxb-featured" aria-label="The best of this banner">
            {h.crown.map((c) => {
              const p = prizeOf(c.key);
              return (
                <li
                  key={c.key}
                  className={`hxb-feat ${c.owned ? "is-owned" : ""}`}
                  style={{ ["--hx-color" as string]: LOOK[c.key === signature(banner) ? "legendary" : "epic"].color }}
                  aria-label={`${p.name}${c.owned ? " — yours" : ""}`}
                >
                  <Thumb k={c.key} />
                  {c.owned && (
                    <span className="hxb-feat-got" aria-hidden="true">
                      ✓
                    </span>
                  )}
                </li>
              );
            })}
          </ul>

          {h.complete ? (
            <p className="hxb-done-line">
              {h.otherComplete
                ? "Every part the water had is yours. Your stars keep counting."
                : "Every part here is yours."}
              {!h.otherComplete && (
                <button className="hx-link" onClick={() => onBanner(banner === "crest" ? "curio" : "crest")}>
                  Try {h.otherName}.
                </button>
              )}
            </p>
          ) : (
            <>
              <p className="hxb-left">Still in the water: {leftLine(h.left)}</p>
              <p className="hxb-pity">
                {!h.guaranteePayableHere
                  ? `No Legendary left here — your guarantee is waiting on ${h.otherName}.`
                  : h.toPity === 0
                    ? "The next one is guaranteed."
                    : `${h.toPity} draws to a guaranteed Legendary`}
              </p>
              {/* the guarantee, as a bar as well as a number */}
              {h.guaranteePayableHere && (
                <div className="hxb-pity-bar" aria-hidden="true">
                  <span style={{ width: `${100 * (1 - h.toPity / PITY_AT)}%` }} />
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* the draw, big, along the bottom */}
      {!h.complete && (
        <div className="hxb-actions">
          <button className="hxb-draw" disabled={!h.canPull} onClick={() => go(h.pull())}>
            <span className="hxb-draw-n">Draw once</span>
            <span className="hxb-draw-cost">{h.cost}</span>
          </button>
          <button className="hxb-draw is-ten" disabled={!h.canPullTen} onClick={() => go(h.pullTen())}>
            <span className="hxb-draw-n">{h.tenSize < 10 ? `Draw the last ${h.tenSize}` : "Draw ten"}</span>
            <span className="hxb-draw-cost">{h.tenSize < 10 ? h.tenSize * h.cost : h.tenCost}</span>
          </button>
        </div>
      )}
      {!h.canPull && !h.complete && (
        <p className="hxb-short">Practice earns glimmers. Fifteen minutes a day is twenty, and every further stretch pays more.</p>
      )}

      <details className="hxb-odds">
        <summary>Odds and how this works</summary>
        <p>
          Every draw gives you something you don&apos;t own yet. While all four shelves have something on
          them: {odds}. Once a shelf is empty, its draws go to the nearest shelf that isn&apos;t.
        </p>
        <p>
          Stars come from practice days only — the Hatchery cannot be bought with money, and everything in
          it is also on the shop&apos;s shelf.
        </p>
      </details>
    </div>
  );
}
