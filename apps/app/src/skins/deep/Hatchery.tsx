/**
 * The Hatchery — the Deep's draw, and its one loud animation.
 *
 * The den's retrieval ceremony is deliberately calm (Inky hauls a rock in, you
 * pry it open). This is the opposite on purpose: it is the moment the player
 * came for, and it escalates with what they actually got.
 *
 * The tell is COLOUR, and it lands before the prize does — that is the whole
 * trick behind a Genshin/Wuwa pull. The egg charges neutral teal, then commits
 * to the rarity's colour a beat BEFORE it cracks, so the player knows what is
 * coming while it is still coming. Everything else scales off that one signal:
 * ray count, an erupting pillar, a screen flash, how long the hold lasts, and
 * how hard the haptics hit. A common is over in under two seconds; a legendary
 * takes its time and earns it.
 *
 * Portalled to <body> like the ceremony, for the same reason: .sk-home isolates
 * its stacking context and the fixed tab bar would paint over it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  impactMedium,
  notifySuccess,
  selectionChanged,
  selectionStart,
  tapLight,
} from "../../ui/haptics.ts";
import { PULL_COST, TEN_COST, type Pull, type Rarity } from "./gacha.ts";
import egg from "./img/egg.webp";
import { prizeOf } from "./prize.ts";
import { reducedMotion } from "./reducedMotion.ts";
import { useHatchery } from "./useHatchery.ts";

/** What each tier is worth showing. One row per rarity, and nothing else in
 *  the component branches on rarity — add a tier here and it is fully staged. */
const LOOK: Record<Rarity, { label: string; color: string; rays: number; pillar: boolean; flash: boolean; hold: number }> = {
  common: { label: "Common", color: "#3fe0c8", rays: 0, pillar: false, flash: false, hold: 1500 },
  rare: { label: "Rare", color: "#5b9cff", rays: 6, pillar: false, flash: false, hold: 1900 },
  epic: { label: "Epic", color: "#a97bf0", rays: 12, pillar: true, flash: false, hold: 2400 },
  legendary: { label: "Legendary", color: "#f5c451", rays: 20, pillar: true, flash: true, hold: 3200 },
};

type Phase = "charge" | "commit" | "burst" | "card";

/** Beat lengths, in ms. `commit` is when the colour gives the game away. */
const CHARGE_MS = 1100;
const COMMIT_MS = 700;
const BURST_MS = 620;

function Rays({ n, color }: { n: number; color: string }) {
  const rays = useMemo(
    () => Array.from({ length: n }, (_, i) => ({ a: (360 / n) * i + (i % 2) * 6, d: (i % 5) * 0.045 })),
    [n],
  );
  return (
    <div className="hx-rays" aria-hidden="true">
      {rays.map((r, i) => (
        <span
          key={i}
          className="hx-ray"
          // Bright at the centre and still bright past the egg's edge before it
          // goes. Running the gradient the other way (or stopping straight to
          // transparent) puts all the light under the shell, where none shows.
          style={{
            rotate: `${r.a}deg`,
            background: `linear-gradient(to top, ${color} 0%, ${color} 42%, transparent 100%)`,
            animationDelay: `${r.d}s`,
          }}
        />
      ))}
    </div>
  );
}

/** One draw, staged. Calls onDone once the card is up and dismissed.
 *  Exported for the preview harness (scripts/hatch-preview*), not for the app. */
export function Reveal({ pull, onDone }: { pull: Pull; onDone: () => void }) {
  const calm = reducedMotion();
  const look = LOOK[pull.rarity];
  const [phase, setPhase] = useState<Phase>(calm ? "card" : "charge");
  const timers = useRef<number[]>([]);

  const skip = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setPhase("card");
  }, []);

  useEffect(() => {
    if (calm) return;
    const at = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));
    selectionStart();
    // the charge: three quickening ticks while the seams light
    at(200, () => selectionChanged());
    at(600, () => selectionChanged());
    at(900, () => selectionChanged());
    at(CHARGE_MS, () => setPhase("commit"));
    // the commit beat carries the colour — and the tier's own weight of haptic
    at(CHARGE_MS + 120, () => (look.flash || look.pillar ? impactMedium() : selectionChanged()));
    at(CHARGE_MS + COMMIT_MS, () => {
      setPhase("burst");
      impactMedium();
    });
    at(CHARGE_MS + COMMIT_MS + BURST_MS, () => {
      setPhase("card");
      notifySuccess();
    });
    return () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
    // one staging per draw
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prize = prizeOf(pull.key);
  const lit = phase !== "charge"; // the colour is out
  const vars = { ["--hx-color" as string]: look.color, ["--hx-hold" as string]: `${look.hold}ms` };

  return (
    <div className={`hx-reveal is-${phase} is-${pull.rarity}`} style={vars} onClick={phase === "card" ? onDone : skip}>
      {phase === "burst" && look.flash && <div className="hx-flash" aria-hidden="true" />}
      {(phase === "burst" || phase === "card") && look.rays > 0 && <Rays n={look.rays} color={look.color} />}
      {(phase === "burst" || phase === "card") && look.pillar && <div className="hx-pillar" aria-hidden="true" />}

      {/* The egg is one photograph for every tier, so the rarity has to be
          painted ONTO it: .hx-tint is a sheet of the tier's colour masked by the
          egg's own alpha, which is what makes a legendary's shell go gold
          instead of leaving the tell to the halo alone. */}
      {phase !== "card" && (
        <div className="hx-egg-wrap" style={{ ["--hx-egg" as string]: `url(${egg})` }} aria-hidden="true">
          <div className="hx-halo" style={{ background: lit ? look.color : "#3fe0c8" }} />
          <img className="hx-egg" src={egg} alt="" />
          {lit && <div className="hx-tint" />}
          <div className="hx-seams" style={{ color: lit ? look.color : "#3fe0c8" }} />
        </div>
      )}

      {phase === "card" && (
        <div className="hx-card" role="status">
          <span className="hx-tier">{look.label}</span>
          {prize.thumb && <img className="hx-thumb" src={prize.thumb} alt="" aria-hidden="true" />}
          <span className="hx-name">{prize.name}</span>
          <span className="hx-slot">{prize.slot}</span>
          {pull.duplicate ? (
            <span className="hx-dupe">Already yours — {pull.refund} glimmers back</span>
          ) : (
            <span className="hx-new">New — ready to wear</span>
          )}
          {pull.pitied && <span className="hx-pity">Guaranteed</span>}
          <span className="hx-tap">Tap to continue</span>
        </div>
      )}
      {phase !== "card" && <span className="hx-tap hx-tap-skip">Tap to skip</span>}
    </div>
  );
}

/** Walks a run of draws one at a time, then shows what the run produced. */
function Run({ pulls, onClose }: { pulls: Pull[]; onClose: () => void }) {
  const [i, setI] = useState(0);
  const done = i >= pulls.length;
  if (done && pulls.length > 1) return <Summary pulls={pulls} onClose={onClose} />;
  if (done) return null;
  return <Reveal key={i} pull={pulls[i]} onDone={() => (i + 1 >= pulls.length && pulls.length === 1 ? onClose() : setI(i + 1))} />;
}

function Summary({ pulls, onClose }: { pulls: Pull[]; onClose: () => void }) {
  const refunded = pulls.reduce((n, p) => n + p.refund, 0);
  return (
    <div className="hx-summary">
      <h2 className="hx-summary-title">What the water gave up</h2>
      <ul className="hx-grid">
        {pulls.map((p, i) => {
          const prize = prizeOf(p.key);
          return (
            <li key={i} className={`hx-cell is-${p.rarity}`} style={{ ["--hx-color" as string]: LOOK[p.rarity].color }}>
              {prize.thumb && <img src={prize.thumb} alt="" aria-hidden="true" />}
              <span className="hx-cell-name">{prize.name}</span>
              {p.duplicate && <span className="hx-cell-dupe">dupe</span>}
            </li>
          );
        })}
      </ul>
      {refunded > 0 && <p className="hx-summary-note">{refunded} glimmers back from duplicates.</p>}
      <button className="hx-done" onClick={onClose}>
        Done
      </button>
    </div>
  );
}

export function Hatchery({ onClose }: { onClose: () => void }) {
  const h = useHatchery();
  const [run, setRun] = useState<Pull[] | null>(null);

  const one = () => {
    const got = h.pull();
    if (got) {
      tapLight();
      setRun([got]);
    }
  };
  const ten = () => {
    const got = h.pullTen();
    if (got.length > 0) {
      tapLight();
      setRun(got);
    }
  };

  return createPortal(
    <div className="hx" role="dialog" aria-modal="true" aria-label="The Hatchery">
      {run ? (
        <Run pulls={run} onClose={() => setRun(null)} />
      ) : (
        <>
          <header className="hx-head">
            <button className="hx-back" onClick={onClose} aria-label="Leave the Hatchery">
              ✕
            </button>
            <span className="sk-label">The Deep</span>
            <h1 className="hx-title">The Hatchery</h1>
          </header>

          <div className="hx-stage" aria-hidden="true">
            <div className="hx-halo hx-idle-halo" />
            <img className="hx-egg hx-idle" src={egg} alt="" />
          </div>

          <p className="hx-purse">
            {h.balance} glimmers · {h.pulls} drawn
          </p>
          <p className="hx-pity-note">
            {h.toPity === 0 ? "The next one is guaranteed." : `${h.toPity} to a guaranteed Legendary.`}
          </p>

          <div className="hx-actions">
            <button className="hx-draw" disabled={!h.canPull} onClick={one}>
              Draw once · {PULL_COST}
            </button>
            <button className="hx-draw is-ten" disabled={!h.canPullTen} onClick={ten}>
              Draw ten · {TEN_COST}
            </button>
          </div>
          {!h.canPull && <p className="hx-short">Practise to earn more glimmers.</p>}
          <p className="hx-odds">
            Legendary 0.4% · Epic 3.6% · Rare 18%. Glimmers come from practice only — the Hatchery
            cannot be bought with money.
          </p>
        </>
      )}
    </div>,
    document.body,
  );
}
