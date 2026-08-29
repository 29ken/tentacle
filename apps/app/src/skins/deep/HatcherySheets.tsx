/**
 * The two sheets behind the door: Rates and History.
 *
 * Genshin's parchment, not WuWa's webview table — light paper, dark ink, a
 * coloured header bar per tier. Both games open these from the banner's
 * bottom-left and both PUBLISH the base and the consolidated rate on the
 * Rates sheet; neither shows the soft-pity curve or the player's own count,
 * which is the one thing their players build trackers to recover. This sheet
 * prints both.
 *
 * Every number here is GENERATED from the tables the roll reads — WEIGHTS,
 * PITY_RAMP, BOOST_SHARE, SPARE_AT, REBATE — so nothing printed can drift
 * from what the dice do.
 */
import { useState, type ReactNode } from "react";
import { BANNERS, BANNER_IDS, tierOf, type BannerId } from "./banners.ts";
import { BOOSTS, BOOST_SHARE, isBoost, potionsAt } from "./boosts.ts";
import {
  PITY_AT,
  PITY_RAMP,
  RARE_FLOOR,
  RARITIES,
  WEIGHTS,
  consolidatedLegendaryPct,
  legendaryPct,
  ownedSet,
  toPity,
  toRareFloor,
  useGacha,
} from "./gacha.ts";
import { DAILY, DAILY_AT_MIN, useGlimmers } from "./glimmers.ts";
import { Art, Stars, TIER_ORDER } from "./HatcheryBits.tsx";
import { LOOK } from "./HatcheryRun.tsx";
import { prizeOf } from "./prize.ts";
import { REBATE, REFINE_CAP, SPARE_AT, ledgerRows } from "./refine.ts";
import { bannerOf } from "./banners.ts";

/** About 1 in N draws is a potion, folded from the two tables that decide it. */
function potionOdds(): number {
  let p = 0;
  for (const r of RARITIES) p += (WEIGHTS[r] / 100) * BOOST_SHARE[r];
  return Math.round(1 / p);
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="hxs" role="dialog" aria-modal="true" aria-label={title}>
      <div className="hxs-paper">
        <div className="hxs-head">
          <h2>{title}</h2>
          <button className="hxs-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="hxs-body">{children}</div>
      </div>
    </div>
  );
}

export function Rates({ banner, onClose }: { banner: BannerId; onClose: () => void }) {
  const draws = useGacha((s) => s.draws);
  const unlocked = useGlimmers((s) => s.unlocked);
  const owned = ownedSet(unlocked, draws);
  const b = BANNERS[banner];
  const rampFrom = PITY_AT - PITY_RAMP.length + 1;

  return (
    <Sheet title="Rates" onClose={onClose}>
      {TIER_ORDER.map((r) => (
        <section key={r} className={`hxs-tier is-${r}`} style={{ ["--hx-color" as string]: LOOK[r].color }}>
          <header className="hxs-bar">
            <Stars rarity={r} />
            <b>{LOOK[r].label}</b>
            <span>
              {WEIGHTS[r]}%{r === "legendary" && ` · incl. guarantee ${consolidatedLegendaryPct()}%`}
            </span>
          </header>
          <ul className="hxs-items">
            {tierOf(b, r).map((k) => (
              <li key={k} className={owned.has(k) ? "is-owned" : ""}>
                <Art k={k} />
                <span>{prizeOf(k).name}</span>
                {owned.has(k) && <i aria-label="yours">✓</i>}
              </li>
            ))}
            {potionsAt(r).map((k) => (
              <li key={k} className="is-potion">
                <Art k={k} />
                <span>{BOOSTS[k].name}</span>
                <em>{BOOSTS[k].blurb}</em>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section className="hxs-rules">
        <h3>Guarantees</h3>
        <p>
          A Rare or better every <b>{RARE_FLOOR}</b>. A Legendary within <b>{PITY_AT}</b> — the odds climb from
          draw {rampFrom}:
        </p>
        <ol className="hxs-ramp" aria-label="Legendary odds by draw">
          {Array.from({ length: PITY_AT }, (_, i) => (
            <li key={i} className={i >= rampFrom - 1 ? "is-ramp" : ""}>
              <b>{i + 1}</b>
              {legendaryPct(i)}%
            </li>
          ))}
        </ol>
        <p>
          Tap a Legendary on the door to wish for it: the guarantee hands it over, and a lucky Legendary before
          then is it half the time.
        </p>
        <h3>Copies</h3>
        <p>
          New parts first. A copy refines its slot: {SPARE_AT.join(" · ")} spares. Wear refined gear for up to +
          {REFINE_CAP} ✦ a day. Past the last rung a copy pays ✦ {REBATE.common}–{REBATE.legendary}.
        </p>
        <h3>Potions</h3>
        <p>About 1 draw in {potionOdds()}. Never Legendary.</p>
        <p className="hxs-vow">
          Practice only — {DAILY_AT_MIN} minutes is {DAILY} ✦. No money, ever.
        </p>
      </section>
    </Sheet>
  );
}

type Filter = "all" | BannerId;

export function Log({ onClose }: { onClose: () => void }) {
  const draws = useGacha((s) => s.draws);
  const unlocked = useGlimmers((s) => s.unlocked);
  const [only, setOnly] = useState<Filter>("all");

  const rows = ledgerRows(draws, unlocked);
  // newest first; a potion belongs to no banner, so it shows under every filter
  const shown = rows.filter((r) => only === "all" || isBoost(r.rec.k) || bannerOf(r.rec.k) === only).reverse();
  const legendaries = rows.filter((r) => r.rarity === "legendary").length;

  return (
    <Sheet title="History" onClose={onClose}>
      <div className="hxs-counters">
        <span>
          <b>{draws.length}</b> draws
        </span>
        <span>
          <b>{legendaries}</b> Legendary
        </span>
        <span>
          Legendary within <b>{toPity(draws) + 1}</b>
        </span>
        <span>
          Rare+ within <b>{toRareFloor(draws) + 1}</b>
        </span>
      </div>
      <div className="hxs-filter" role="tablist" aria-label="Banner">
        {(["all", ...BANNER_IDS] as Filter[]).map((f) => (
          <button
            key={f}
            role="tab"
            aria-selected={only === f}
            className={only === f ? "is-on" : ""}
            onClick={() => setOnly(f)}
          >
            {f === "all" ? "All" : BANNERS[f].name.replace(/^The /, "")}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="hxs-empty">Nothing drawn yet.</p>
      ) : (
        <ol className="hxs-log">
          {shown.map((r, i) => {
            const p = prizeOf(r.rec.k);
            const head = i === 0 || shown[i - 1].run !== r.run;
            return (
              <li
                key={r.rec.i}
                className={`hxs-row is-${r.rarity}${head ? " is-head" : ""}`}
                style={{ ["--hx-color" as string]: LOOK[r.rarity].color }}
              >
                {head && (
                  <span className="hxs-run">
                    {r.rec.d || "Before"} · ×{r.size}
                  </span>
                )}
                <Art k={r.rec.k} />
                <span className="hxs-row-name">{p.name}</span>
                <Stars rarity={r.rarity} />
                <span className="hxs-row-tag">
                  {isBoost(r.rec.k)
                    ? BOOSTS[r.rec.k].blurb
                    : r.copies === 0
                      ? "New"
                      : r.rebate > 0
                        ? `+${r.rebate} ✦`
                        : `Copy ${r.copies + 1}`}
                </span>
                {r.guaranteed && <span className="hxs-row-g">Guaranteed</span>}
              </li>
            );
          })}
        </ol>
      )}
    </Sheet>
  );
}
