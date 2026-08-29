/**
 * The Hatchery's door — two banners, the purse, and what the water still holds.
 *
 * Every published number here is GENERATED from the tables the roll actually
 * uses: the odds legend renders from WEIGHTS, the counts from remainingByTier.
 * A percentage typed into prose beside a table it does not read is the one
 * indefensible bug in a design like this, so there is no prose number.
 *
 * "Still in the water" is the honest replacement for a rate-up. It is strictly
 * more information than any percentage, it sharpens as the collection fills,
 * and the crown is either still in there or it is not — and the child can see
 * which.
 */
import { RARITIES, WEIGHTS, type Rarity } from "./gacha.ts";
import egg from "./img/egg.webp";
import { LOOK } from "./HatcheryRun.tsx";
import { prizeOf } from "./prize.ts";
import { PITY_AT } from "./gacha.ts";
import { BANNERS, BANNER_IDS, type BannerId } from "./banners.ts";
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

  // Rendered from the weights table rather than restated, so it can never drift
  // from what the roll does.
  const odds = RARITIES.filter((r) => r !== "common")
    .reverse()
    .map((r) => `${LOOK[r].label} ${WEIGHTS[r]}%`)
    .join(" · ");

  return (
    <>
      <div className="hx-tabs" role="tablist" aria-label="Banner">
        {BANNER_IDS.map((id, i) => (
          <button
            key={id}
            role="tab"
            id={`hx-tab-${id}`}
            aria-selected={banner === id}
            aria-controls="hx-panel"
            tabIndex={banner === id ? 0 : -1}
            className={`hx-tab ${banner === id ? "is-on" : ""}`}
            style={{ ["--hx-banner" as string]: BANNERS[id].accent }}
            onKeyDown={(e) => {
              const n = BANNER_IDS.length;
              if (e.key === "ArrowRight") onBanner(BANNER_IDS[(i + 1) % n]);
              else if (e.key === "ArrowLeft") onBanner(BANNER_IDS[(i - 1 + n) % n]);
              else if (e.key === "Home") onBanner(BANNER_IDS[0]);
              else if (e.key === "End") onBanner(BANNER_IDS[n - 1]);
              else return;
              e.preventDefault();
            }}
            onClick={() => onBanner(id)}
          >
            {BANNERS[id].name}
          </button>
        ))}
      </div>

      <div className="hx-panel" id="hx-panel" role="tabpanel" aria-labelledby={`hx-tab-${banner}`}>
        <p className="hx-blurb">{h.banner.blurb}</p>

        <div className="hx-stage" aria-hidden="true">
          <div className="hx-halo hx-idle-halo" style={{ background: h.banner.accent }} />
          <img className="hx-egg hx-idle" src={egg} alt="" />
          {/* the guarantee, told in the material as well as the number */}
          <div
            className="hx-seams hx-idle-seams"
            style={{
              color: h.banner.accent,
              opacity: 0.15 + 0.85 * (1 - Math.min(1, h.toPity / PITY_AT)),
            }}
          />
        </div>

        <p className="hx-purse">
          ★ {h.stars} {h.stars === 1 ? "star" : "stars"}
          <span className="hx-found">
            {h.found} of {h.total} found
          </span>
        </p>

        {h.complete ? (
          <p className="hx-done-line">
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
            <p className="hx-left">Still in the water: {leftLine(h.left)}</p>
            <p className="hx-pity-note">
              {!h.guaranteePayableHere
                ? `No Legendary left here — your guarantee is waiting on ${h.otherName}.`
                : h.toPity === 0
                  ? "The next one is guaranteed."
                  : `${h.toPity} draws to a guaranteed Legendary.`}
            </p>

            <div className="hx-actions">
              <button className="hx-draw" disabled={!h.canPull} onClick={() => go(h.pull())}>
                Draw once · {h.cost}★
              </button>
              <button className="hx-draw is-ten" disabled={!h.canPullTen} onClick={() => go(h.pullTen())}>
                {h.tenSize < 10 ? `Draw the last ${h.tenSize} · ${h.tenSize}★` : `Draw ten · ${h.tenCost}★`}
              </button>
            </div>
            {!h.canPull && <p className="hx-short">A day at the instrument is a star. Fifteen minutes earns it.</p>}
          </>
        )}

        <ul className="hx-crown" aria-label="The best of this banner">
          {h.crown.map((c) => {
            const prize = prizeOf(c.key);
            return (
              // the name rides on the label rather than a visually-hidden span:
              // this codebase has no sr-only utility, and inventing one here
              // would have shipped eight captions stacked over the artwork
              <li
                key={c.key}
                className={`hx-crown-cell ${c.owned ? "is-owned" : ""}`}
                aria-label={`${prize.name}${c.owned ? " — yours" : ""}`}
              >
                {prize.thumb ? (
                  <img src={prize.thumb} alt="" aria-hidden="true" />
                ) : (
                  <span className="hx-swatch" style={{ background: prize.swatch ?? "#888" }} />
                )}
              </li>
            );
          })}
        </ul>

        <p className="hx-odds">
          Every draw gives you something you don&apos;t own yet. While all four shelves have something on
          them: {odds}. Once a shelf is empty, its draws go to the nearest shelf that isn&apos;t.
        </p>
        <p className="hx-policy">
          Stars come from practice days only — the Hatchery cannot be bought with money, and everything in
          it is also on the shop&apos;s shelf.
        </p>
      </div>
    </>
  );
}
