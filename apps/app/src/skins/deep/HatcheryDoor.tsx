/**
 * The Hatchery's door — WuWa's screen anatomy in portrait, with Genshin's
 * sheets behind it.
 *
 * Both games are landscape-only, so this is a re-flow, not a copy:
 *   · the whole screen IS the banner (WuWa). No framed card — a Genshin card
 *     inside a 390px-wide phone leaves the character 200px tall;
 *   · two art tabs across the top (Genshin's top rail, cut to two). A left
 *     column steals the width a phone does not have;
 *   · one purse pill top-right, read-only — there is no "+" because there is
 *     nothing to buy;
 *   · the rules line on the banner's face with its numbers in the accent
 *     (WuWa), the base rates kept OFF the face and inside Rates, exactly as
 *     both games do;
 *   · the name plate bottom-right of the art: icon square, name, three to five
 *     sparkle stars (WuWa's 4-point glyph, which rhymes with ✦), and NEW where
 *     they put UP!;
 *   · two round icon buttons bottom-left for Rates and History, and the two
 *     pull pills bottom-right, ×5 on the far right, the cost inside the pill
 *     and only the cost turning warning-coloured when short (Genshin's orange
 *     ×10). The button never hides.
 *
 * And the one place this deliberately beats the reference: the two meters.
 * Both games make you count a history table to know where you stand. Here the
 * 4★ floor is five dots and the 5★ counter is a bar that MARKS where the odds
 * start climbing, so the soft pity is visible rather than folklore.
 *
 * The featured art is Inky wearing the featured part: the Path if the player
 * named one, else an unowned 5★ that changes daily. It is this skin's
 * splash art, and it needs no new asset. There is no rate-up behind it.
 */
import { useEffect, useState } from "react";
import { dayKey } from "../../state/studioTime.ts";
import { tapLight } from "../../ui/haptics.ts";
import { BANNERS, BANNER_IDS, crown, type BannerId } from "./banners.ts";
import { FOUR_FLOOR, PITY_AT, PITY_RAMP, rarityOf, type Draw } from "./gacha.ts";
import { prewarmApproach } from "./Approach.tsx";
import { prewarmGate } from "./Gate3D.tsx";
import { Art, Stars } from "./HatcheryBits.tsx";
import { LOOK } from "./HatcheryRun.tsx";
import { Log, Rates } from "./HatcherySheets.tsx";
import { InkyImage, looksFor } from "./InkyHero.tsx";
import { prizeFace, prizeOf } from "./prize.ts";
import { useHatchery } from "./useHatchery.ts";
import { useInkyLook } from "./useInkyLook.ts";
import { useTf } from "../../i18n.ts";

type Sheet = "rates" | "log" | null;

/** The face a banner wears on its tab — its rarest piece. */
const signature = (id: BannerId): string => crown(BANNERS[id])[0];

/** The banner's face today: the Path if named, else one unowned 5★ — a
 *  different one each day, so the art moves without a rate-up behind it. */
function featuredOf(path: string | null, crowns: { key: string; owned: boolean }[]): string {
  if (path) return path;
  const fresh = crowns.filter((c) => !c.owned && rarityOf(c.key) === "five");
  if (fresh.length === 0) return crowns[0].key;
  const day = Math.floor(Date.parse(dayKey()) / 86_400_000);
  return fresh[day % fresh.length].key;
}

/** A row of dots: `at` filled, the last one a star. For a short counter. */
function Dots({ n, at, label, left }: { n: number; at: number; label: string; left: number }) {
  const tf = useTf();
  return (
    <div className="hxb-dots" role="img" aria-label={tf("{what} within {n}", { what: label, n: left })}>
      <span className="hxb-dots-label">{label}</span>
      <span className="hxb-dots-row">
        {Array.from({ length: n }, (_, i) => (
          <i key={i} className={`${i < at ? "is-on" : ""}${i === n - 1 ? " is-last" : ""}`} />
        ))}
      </span>
      <span className="hxb-dots-n">{left <= 1 ? "next" : `in ${left}`}</span>
    </div>
  );
}

/**
 * The 5★ meter. Twenty-five dots do not fit a phone, so the long counter is a
 * bar — and the bar can say something the dots could not: where the odds start
 * climbing. The lit segment is the soft-pity zone, and the marker crossing
 * into it is the thing worth seeing.
 */
function PityBar({ at, left }: { at: number; left: number }) {
  const tf = useTf();
  const rampFrom = PITY_AT - PITY_RAMP.length;
  return (
    <div className="hxb-dots" role="img" aria-label={tf("5 star within {n}", { n: left })}>
      <span className="hxb-dots-label">5★</span>
      <span className={`hxb-bar${at >= rampFrom ? " is-hot" : ""}`}>
        <i className="hxb-bar-ramp" style={{ left: `${(100 * rampFrom) / PITY_AT}%` }} />
        <i className="hxb-bar-fill" style={{ width: `${(100 * at) / PITY_AT}%` }} />
      </span>
      <span className="hxb-dots-n">{left <= 1 ? "next" : `in ${left}`}</span>
    </div>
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
  const tf = useTf();
  const h = useHatchery(banner);
  const [sheet, setSheet] = useState<Sheet>(null);
  // Fetch the reveal's 3D engine while the child reads the banner, so Draw
  // starts on the first frame rather than after a chunk download.
  useEffect(() => {
    prewarmGate();
    prewarmApproach();
  }, []);
  const face = useInkyLook((s) => s.face);
  const colorway = useInkyLook((s) => s.colorway);

  const go = (draws: Draw[]) => {
    if (draws.length === 0) return;
    tapLight();
    onRun(draws);
  };

  const feat = featuredOf(h.path, h.crown);
  const featRarity = rarityOf(feat);
  const featOwned = h.crown.some((c) => c.key === feat && c.owned);
  const sinceFour = FOUR_FLOOR - 1 - h.toFour;
  const worn = prizeFace({ face, colorway, updatedAt: null }, feat);
  const look = looksFor(worn.face, worn.colorway, true);

  return (
    <div className="hxb" style={{ ["--hx-banner" as string]: h.banner.accent }}>
      <div className="hxb-top">
        <div className="hxb-tabs" role="tablist" aria-label="Banner">
          {BANNER_IDS.map((id, i) => (
            <button
              key={id}
              role="tab"
              id={`hx-tab-${id}`}
              aria-selected={banner === id}
              aria-controls="hx-panel"
              tabIndex={banner === id ? 0 : -1}
              className={`hxb-tab${banner === id ? " is-on" : ""}`}
              style={{ ["--hx-banner" as string]: BANNERS[id].accent }}
              onKeyDown={(e) => {
                const n = BANNER_IDS.length;
                if (e.key === "ArrowRight" || e.key === "ArrowDown") onBanner(BANNER_IDS[(i + 1) % n]);
                else if (e.key === "ArrowLeft" || e.key === "ArrowUp") onBanner(BANNER_IDS[(i - 1 + n) % n]);
                else return;
                e.preventDefault();
              }}
              onClick={() => onBanner(id)}
            >
              <Art k={signature(id)} />
              <span>{BANNERS[id].name.replace(/^The /, "")}</span>
            </button>
          ))}
        </div>
        <span className="hxb-purse">
          <span aria-hidden="true">✦</span> {h.glimmers}
        </span>
      </div>

      <div
        className="hxb-hero"
        id="hx-panel"
        role="tabpanel"
        aria-labelledby={`hx-tab-${banner}`}
        style={{ ["--hx-color" as string]: LOOK[featRarity].color }}
      >
        <div className="hxb-hero-text">
          <span className="hxb-kicker">{h.banner.name}</span>
          <p className="hxb-rule">
            4★ every <b>{FOUR_FLOOR}</b> · 5★ within <b>{PITY_AT}</b>
          </p>
        </div>
        <InkyImage key={feat} className="hxb-inky" src={look.src} parts={look.parts} />
        <div className="hxb-plate">
          <span className="hxb-plate-icon">
            <Art k={feat} />
          </span>
          <span className="hxb-plate-text">
            <span className="hxb-plate-name">{prizeOf(feat).name}</span>
            <Stars rarity={featRarity} />
          </span>
          {featOwned ? (
            <span className="hxb-tag is-owned">Yours</span>
          ) : h.path === feat ? (
            <span className="hxb-tag is-path">Wishing</span>
          ) : (
            <span className="hxb-tag">New</span>
          )}
        </div>
      </div>

      <div className="hxb-meters">
        <PityBar at={h.since} left={h.toPity + 1} />
        <Dots n={FOUR_FLOOR} at={sinceFour} label="4★" left={h.toFour + 1} />
      </div>

      <div className="hxb-row">
        <ul className="hxb-featured" aria-label="Also in this banner — tap a 5 star to wish for it">
          {h.crown.map((c) => {
            const r = rarityOf(c.key);
            const can = r === "five" && !c.owned;
            const on = h.path === c.key;
            return (
              <li
                key={c.key}
                className={`hxb-feat is-${r}${c.owned ? " is-owned" : ""}${on ? " is-path" : ""}`}
                style={{ ["--hx-color" as string]: LOOK[r].color }}
              >
                <button
                  disabled={!can}
                  aria-pressed={on}
                  aria-label={
                    c.owned
                      ? tf("{prize} — yours", { prize: prizeOf(c.key).name })
                      : can
                        ? tf("{prize} — wish for it", { prize: prizeOf(c.key).name })
                        : prizeOf(c.key).name
                  }
                  onClick={() => {
                    tapLight();
                    h.setPath(on ? null : c.key);
                  }}
                >
                  <Art k={c.key} />
                </button>
              </li>
            );
          })}
        </ul>
        <span className="hxb-count">
          {h.found}/{h.total}
        </span>
      </div>

      <div className="hxb-actions">
        <span className="hxb-icons">
          <button className="hxb-icon" aria-label="Rates" onClick={() => setSheet("rates")}>
            i
          </button>
          <button className="hxb-icon" aria-label="History" onClick={() => setSheet("log")}>
            ◷
          </button>
        </span>
        <button className="hxb-draw" disabled={!h.canPull} onClick={() => go(h.pull())}>
          <span className="hxb-draw-n">Draw ×1</span>
          <span className={`hxb-draw-cost${h.glimmers < h.cost ? " is-short" : ""}`}>✦ {h.cost}</span>
        </button>
        <button className="hxb-draw is-ten" disabled={!h.canPullMulti} onClick={() => go(h.pullMulti())}>
          <span className="hxb-draw-n">Draw ×{h.multi}</span>
          <span className={`hxb-draw-cost${h.glimmers < h.multiCost ? " is-short" : ""}`}>✦ {h.multiCost}</span>
        </button>
      </div>

      {sheet === "rates" && <Rates banner={banner} onClose={() => setSheet(null)} />}
      {sheet === "log" && <Log onClose={() => setSheet(null)} />}
    </div>
  );
}
