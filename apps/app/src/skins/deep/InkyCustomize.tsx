/**
 * "Your Inky" — the customization sheet, and the only place glimmers are spent.
 *
 * SHAPED LIKE A CHARACTER SCREEN (Ken, 2026-08-15): he stays big at the top,
 * and under him is ONE row of categories — eyes, mouth, cheeks, hat, extras,
 * colour — shown as the PICTURE of what that slot is wearing, with the slot's
 * name captioned under it. The row doubles as a read-out of the face you have
 * built. Press one and the options for it fill the space below in a grid that
 * wraps freely, instead of six stacked strips you had to scroll sideways.
 *
 * The options come in the order that helps: what's already yours first, then
 * everything else cheapest-first, so the next thing you can afford is the next
 * thing you see rather than something buried at the end of a row.
 *
 * WHAT IS FREE IS THE INKY HE ARRIVES AS (Ken, 2026-08-15): round eyes, his own
 * smile, gold cheeks, bare head, ink. Everything else — every other eye, mouth,
 * cheek, colourway, hat and extra — is bought with glimmers, which come from
 * practice and practice alone (the den's treasures are prestige, not money).
 *
 * TRY BEFORE YOU BUY (Ken, 2026-08-15): tapping something you have not bought
 * puts it on him instead of buying it, and you can look as long as you like.
 * The try-on is component state and the look store is never touched, so it
 * simply ends when you leave — you cannot walk out of here wearing something
 * you did not pay for, and you cannot be charged for looking.
 *
 * TAKING IT OFF IS THE SAME TAP AS PUTTING IT ON (Ken, 2026-08-20): there is no
 * "take it off" button. Press what you already own in that slot — the ink you
 * were wearing before you tried abyss — and the try-on ends, because that is
 * what you were reaching for anyway.
 *
 * Never a shop in the bad sense: nothing is priced in money, timed, or
 * randomised, and an accessory bought is owned forever.
 *
 * Anything already being worn keeps working whatever the wallet says — the
 * gate is on CHOOSING, not on rendering, so nobody's Inky is undressed by an
 * update.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../../ui/icons.tsx";
import { notifySuccess, selectionChanged, tapLight } from "../../ui/haptics.ts";
import { InkyImage, looksFor } from "./InkyHero.tsx";
import { partKey, pickerOrder, priceOf, useGlimmers } from "./glimmers.ts";
import { useGacha } from "./gacha.ts";
import { useGlimmerBalance } from "./useGlimmerBalance.ts";
import { COLORWAYS, useInkyLook } from "./useInkyLook.ts";
import {
  CHEEK_PARTS,
  COSMETIC_PARTS,
  EYE_PARTS,
  HAT_PARTS,
  MOUTH_PARTS,
  SIZE_MAX,
  SIZE_MIN,
  isCustomised,
  partThumb,
  sizeOf,
  type PartOption,
  type PartSlot,
} from "./parts.ts";

type Kind = "eye" | "mouth" | "cheek" | "hat" | "cos";
/** Colour is a category like any other here, but its tiles are dots, not art. */
type Tab = Kind | "color";

/** Something unbought that he is wearing on approval. One at a time, so the
 *  bar at the bottom is never ambiguous about what "keep it" would buy. */
interface TryOn {
  /** the face slot it fills, or the colourway */
  slot: PartSlot | "colorway";
  id: string;
  /** its price key (see partKey) */
  key: string;
  name: string;
  price: number;
}

interface PartCat {
  tab: Kind;
  label: string;
  slot: PartSlot;
  options: PartOption[];
  /** adds a "None" tile — a hat can be taken off, and taking it off is free */
  optional?: boolean;
  /** what the category tile shows while the slot is empty */
  bare?: string;
}

const PART_CATS: PartCat[] = [
  { tab: "eye", label: "Eyes", slot: "eyes", options: EYE_PARTS },
  { tab: "mouth", label: "Mouth", slot: "mouth", options: MOUTH_PARTS },
  { tab: "cheek", label: "Cheeks", slot: "cheeks", options: CHEEK_PARTS },
  { tab: "hat", label: "Hat", slot: "hat", options: HAT_PARTS, optional: true, bare: "crown" },
  { tab: "cos", label: "Extras", slot: "cosmetic", options: COSMETIC_PARTS, optional: true, bare: "glasses" },
];

/**
 * How big this slot is worn — the one control here that changes a part you
 * already have rather than swapping it for another.
 *
 * KEN'S BRIEF (2026-08-24): the sizes below are measured off his own face, but
 * a bigger hat or smaller eyes is a matter of taste, so let the player drag it.
 * It is a `range`, which means it drags with a finger, nudges with the arrow
 * keys and reads out to a screen reader without any of that being rebuilt here.
 *
 * The middle of the dial is sticky: anything within a couple of per cent of
 * the measured fit snaps to it, so 100% is somewhere a thumb can actually land
 * — and the read-out doubles as the way back, since a number you have dragged
 * away from is the obvious thing to press to undo that.
 *
 * Resizing is FREE and never a purchase. It only ever fits what is already on
 * him, so it is deliberately outside the try-on and the wallet: dragging spends
 * nothing, and the slot's own size travels with the look to the account.
 */
function SizeDial({ cat }: { cat: PartCat }) {
  const face = useInkyLook((s) => s.face);
  const setSize = useInkyLook((s) => s.setSize);
  const size = sizeOf(face, cat.slot);
  const bare = face[cat.slot] === null; // nothing on: nothing to resize
  const pct = Math.round(size * 100);
  return (
    <div className="ink-size">
      <span className="ink-size-label" id={`sz-${cat.tab}`}>
        Size
      </span>
      <input
        className="ink-size-range"
        type="range"
        min={SIZE_MIN}
        max={SIZE_MAX}
        step={0.01}
        value={size}
        disabled={bare}
        aria-labelledby={`sz-${cat.tab}`}
        aria-valuetext={`${pct} per cent${pct === 100 ? ", his own fit" : ""}`}
        onChange={(e) => {
          const n = Number(e.target.value);
          setSize(cat.slot, Math.abs(n - 1) < 0.03 ? 1 : n);
        }}
      />
      <button
        className="ink-size-val"
        disabled={bare || pct === 100}
        aria-label={pct === 100 ? `${cat.label} at his own fit` : `Put ${cat.label} back to his own fit`}
        onClick={() => {
          selectionChanged();
          setSize(cat.slot, 1);
        }}
      >
        {pct}%
      </button>
    </div>
  );
}

/**
 * The options for one category: every tile is the art, ordered yours-first.
 *
 * Every slot is priced now — the free look is the one he arrives in, and the
 * table simply has no price for those (see PRICES), so they fall out as owned
 * without a special case here.
 */
function PartGrid({
  cat,
  balance,
  tryOn,
  onTryOn,
}: {
  cat: PartCat;
  balance: number;
  tryOn: TryOn | null;
  onTryOn: (t: TryOn | null) => void;
}) {
  const chosen = useInkyLook((s) => s.face[cat.slot]);
  const setPart = useInkyLook((s) => s.setPart);
  const unlocked = useGlimmers((s) => s.unlocked);
  const won = useGacha((s) => s.won);
  const keyOf = (id: string) => partKey(cat.tab, id);
  // free, bought, WON, or already being worn — a look never undresses itself,
  // and a part the Hatchery handed over is owned just as firmly as a bought one
  // (it simply lives in its own ledger, so the glimmer purse keeps meaning
  // "what you paid for")
  const owns = (id: string) =>
    priceOf(keyOf(id)) === 0 || unlocked.includes(keyOf(id)) || won.includes(keyOf(id)) || chosen === id;
  return (
    <div className="ink-parts" role="radiogroup" aria-label={cat.label}>
      {cat.optional && (
        <button
          role="radio"
          aria-checked={chosen === null}
          className={["ink-part", chosen === null ? "is-on" : ""].join(" ")}
          onClick={() => {
            selectionChanged();
            setPart(cat.slot, null);
            if (tryOn?.slot === cat.slot) onTryOn(null);
          }}
        >
          <span className="ink-part-none" aria-hidden="true" />
          <span className="ink-part-name">None</span>
        </button>
      )}
      {pickerOrder(cat.options, owns, keyOf).map((o) => {
        const owned = owns(o.id);
        const price = priceOf(keyOf(o.id));
        const afford = balance >= price;
        const trying = tryOn?.key === keyOf(o.id);
        // pressing what's yours in the slot on approval is how a try-on comes off
        const takesOff = owned && tryOn !== null && tryOn.slot === cat.slot;
        return (
          <button
            key={o.id}
            role="radio"
            aria-checked={chosen === o.id}
            aria-label={
              !owned
                ? `${o.name} — trying on costs nothing, ${price} glimmers to keep`
                : takesOff && tryOn
                  ? `${o.name} — takes off ${tryOn.name}`
                  : o.name
            }
            className={[
              "ink-part",
              chosen === o.id ? "is-on" : "",
              trying ? "is-trying" : "",
              owned ? "" : afford ? "is-locked" : "is-locked is-dear",
            ].join(" ")}
            onClick={() => {
              selectionChanged();
              if (owned) {
                setPart(cat.slot, o.id);
                if (takesOff) onTryOn(null);
                return;
              }
              // not yours yet: he wears it while you look, and nothing is spent
              onTryOn({ slot: cat.slot, id: o.id, key: keyOf(o.id), name: o.name, price });
            }}
          >
            <img className="ink-part-art" src={partThumb(cat.tab, o.id)} alt="" draggable={false} />
            <span className="ink-part-name">{o.name}</span>
            {!owned && (
              <span className="ink-part-price">
                <i aria-hidden="true">✦</i>
                {price}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The colourways, in the same tile — and on the same terms — as every other
 *  option: ink is his own, the other eight are bought. */
function ColorGrid({
  balance,
  tryOn,
  onTryOn,
}: {
  balance: number;
  tryOn: TryOn | null;
  onTryOn: (t: TryOn | null) => void;
}) {
  const colorway = useInkyLook((s) => s.colorway);
  const setColorway = useInkyLook((s) => s.setColorway);
  const unlocked = useGlimmers((s) => s.unlocked);
  const won = useGacha((s) => s.won);
  const keyOf = (id: string) => partKey("color", id);
  const owns = (id: string) =>
    priceOf(keyOf(id)) === 0 || unlocked.includes(keyOf(id)) || won.includes(keyOf(id)) || colorway === id;
  return (
    <div className="ink-parts" role="radiogroup" aria-label="Colour">
      {pickerOrder(COLORWAYS, owns, keyOf).map((c) => {
        const owned = owns(c.id);
        const price = priceOf(keyOf(c.id));
        const afford = balance >= price;
        const trying = tryOn?.key === keyOf(c.id);
        const takesOff = owned && tryOn?.slot === "colorway";
        return (
          <button
            key={c.id}
            role="radio"
            aria-checked={colorway === c.id}
            aria-label={
              !owned
                ? `${c.name} — trying on costs nothing, ${price} glimmers to keep`
                : takesOff && tryOn
                  ? `${c.name} — takes off ${tryOn.name}`
                  : c.name
            }
            className={[
              "ink-part",
              colorway === c.id ? "is-on" : "",
              trying ? "is-trying" : "",
              owned ? "" : afford ? "is-locked" : "is-locked is-dear",
            ].join(" ")}
            style={{ ["--sw" as string]: c.swatch }}
            onClick={() => {
              selectionChanged();
              if (owned) {
                setColorway(c.id);
                if (takesOff) onTryOn(null);
                return;
              }
              onTryOn({ slot: "colorway", id: c.id, key: keyOf(c.id), name: c.name, price });
            }}
          >
            <span className="ink-part-dot" aria-hidden="true" />
            <span className="ink-part-name">{c.name}</span>
            {!owned && (
              <span className="ink-part-price">
                <i aria-hidden="true">✦</i>
                {price}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function InkyCustomize({ onClose }: { onClose: () => void }) {
  const worn = useInkyLook((s) => s.face);
  const wornColorway = useInkyLook((s) => s.colorway);
  const setPart = useInkyLook((s) => s.setPart);
  const setColorway = useInkyLook((s) => s.setColorway);
  const resetFace = useInkyLook((s) => s.resetFace);
  const buy = useGlimmers((s) => s.buy);
  const [tab, setTab] = useState<Tab>("eye");
  const cat = PART_CATS.find((c) => c.tab === tab) ?? null;

  // THE TRY-ON (Ken, 2026-08-15). Tapping something you have not bought puts it
  // ON him rather than buying it: the whole point of an accessory is what it
  // looks like, and nobody should have to spend a week's practice to find out.
  //
  // It lives in component state ON PURPOSE — the look store is never touched,
  // so leaving the sheet is all it takes to put it back. There is nothing to
  // roll back and no way to walk out wearing something you did not buy.
  const [tryOn, setTryOn] = useState<TryOn | null>(null);

  // what he shows: everything you own, plus the one thing you are trying on
  const face = tryOn && tryOn.slot !== "colorway" ? { ...worn, [tryOn.slot]: tryOn.id } : worn;
  const colorway = tryOn?.slot === "colorway" ? tryOn.id : wornColorway;
  const built = isCustomised(face);

  // ONCE REBUILT, STAY REBUILT (Ken, 2026-08-28). His own parts are cut from
  // his own render, so the photograph and the rebuild are the same picture —
  // but crossing between them still swaps the base image and mounts or drops
  // five layers, and the size dial's sticky 100% crosses that line twice in a
  // single drag. Latched, a drag from small to big re-mounts nothing.
  // "Reset face" clears it: that is an explicit ask for the photograph back.
  const [everBuilt, setEverBuilt] = useState(false);
  if (built && !everBuilt) setEverBuilt(true);
  const look = looksFor(face, colorway, everBuilt);
  // there is a face to put back, and no try-on standing in front of it
  const canReset = built && !tryOn;
  const swatch = COLORWAYS.find((c) => c.id === colorway)?.swatch ?? "#23272d";

  // The balance is derived, never banked: what practice has earned, less what
  // you have spent. Nothing to reconcile, and it is retroactive for free. The
  // same hook feeds the purse on the home corner, so the two always agree.
  const balance = useGlimmerBalance();
  const short = tryOn ? tryOn.price - balance : 0;

  // What he is really wearing in the slot on approval. Pressing it is how the
  // try-on comes off, so the bar names it rather than offering its own button.
  const wornName = (() => {
    if (!tryOn) return null;
    if (tryOn.slot === "colorway") return COLORWAYS.find((c) => c.id === wornColorway)?.name ?? null;
    const cat = PART_CATS.find((c) => c.slot === tryOn.slot);
    const id = worn[tryOn.slot];
    if (!cat) return null;
    return id ? (cat.options.find((o) => o.id === id)?.name ?? null) : "None";
  })();

  /** Buy what he has on, and it stops being a try-on. */
  const keepIt = () => {
    if (!tryOn || !buy(tryOn.key, balance)) return; // not enough yet
    notifySuccess();
    if (tryOn.slot === "colorway") setColorway(tryOn.id);
    else setPart(tryOn.slot, tryOn.id);
    setTryOn(null);
  };

  const backRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backRef.current?.focus();
    return () => prev?.focus();
  }, []);

  return createPortal(
    <div className="sk-collection ink-cust" role="dialog" aria-modal="true" aria-label="Your Inky">
      <header className="sk-collection-top">
        <button
          ref={backRef}
          className="sk-iconbtn"
          aria-label="Back"
          onClick={() => {
            tapLight();
            onClose();
          }}
        >
          <ArrowLeftIcon />
        </button>
        <div className="sk-collection-heading">
          <span className="sk-label">The Deep</span>
          <h1 className="sk-collection-title">Your Inky</h1>
        </div>
        <span className="ink-purse" aria-label={`${balance} glimmers`}>
          <i aria-hidden="true">✦</i>
          {balance}
        </span>
      </header>

      {/* him, wearing what you have chosen — plus whatever you are trying on */}
      <div className="ink-cust-stage">
        <InkyImage className="ink-cust-preview" src={look.src} parts={look.parts} />
        {/* Reset keeps its place in the stage whether or not there is anything
            to reset: it used to be added and removed, and every first change
            (or try-on) grew the stage by a row and shoved the whole rail and
            grid below it down the screen. Hidden, it still holds the row. */}
        <button
          className={["ink-cust-reset", canReset ? "" : "is-idle"].join(" ")}
          disabled={!canReset}
          tabIndex={canReset ? undefined : -1}
          aria-hidden={canReset ? undefined : true}
          onClick={() => {
            tapLight();
            resetFace();
            setEverBuilt(false);
          }}
        >
          Reset face
        </button>
      </div>

      {/* the try-on bar: what he has on approval, and the only way to keep it.
          Taking it off is a tap on the tile you already own, so the bar says
          which one that is instead of carrying a button of its own. */}
      {tryOn && (
        <div className="ink-tryon" aria-live="polite">
          <span className="ink-tryon-what">
            Trying on <strong>{tryOn.name}</strong>
            {wornName && <small className="ink-tryon-back">Tap {wornName} again to take it off</small>}
          </span>
          <div className="ink-tryon-acts">
            <button
              className="ink-tryon-buy"
              disabled={short > 0}
              aria-label={
                short > 0
                  ? `${short} more glimmers needed to keep ${tryOn.name}`
                  : `Keep ${tryOn.name} for ${tryOn.price} glimmers`
              }
              onClick={keepIt}
            >
              {short > 0 ? (
                <>
                  <i aria-hidden="true">✦</i>
                  {short} to go
                </>
              ) : (
                <>
                  Keep it <i aria-hidden="true">✦</i>
                  {tryOn.price}
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* row 1: what to change, each shown as the thing itself */}
      <div className="ink-cat-rail" role="tablist" aria-label="What to change">
        {PART_CATS.map((c) => {
          const worn = face[c.slot];
          return (
            <button
              key={c.tab}
              role="tab"
              aria-selected={tab === c.tab}
              aria-label={c.label}
              className={["ink-cat", tab === c.tab ? "is-on" : "", worn ? "" : "is-bare"].join(" ")}
              onClick={() => {
                selectionChanged();
                setTab(c.tab);
              }}
            >
              <img
                className="ink-cat-art"
                src={partThumb(c.tab, worn ?? c.bare ?? c.options[0].id)}
                alt=""
                draggable={false}
              />
              <span className="ink-cat-name">{c.label}</span>
            </button>
          );
        })}
        <button
          role="tab"
          aria-selected={tab === "color"}
          aria-label="Colour"
          className={["ink-cat", tab === "color" ? "is-on" : ""].join(" ")}
          style={{ ["--sw" as string]: swatch }}
          onClick={() => {
            selectionChanged();
            setTab("color");
          }}
        >
          <span className="ink-cat-dot" aria-hidden="true" />
          <span className="ink-cat-name">Colour</span>
        </button>
      </div>

      {/* the rail's own caption names the slot, so the panel doesn't repeat it */}
      <section className="ink-cust-section" role="tabpanel" aria-label={cat?.label ?? "Colour"}>
        {cat ? (
          <>
            <SizeDial cat={cat} />
            <PartGrid cat={cat} balance={balance} tryOn={tryOn} onTryOn={setTryOn} />
          </>
        ) : (
          <ColorGrid balance={balance} tryOn={tryOn} onTryOn={setTryOn} />
        )}
      </section>

      <p className="den-hint">
        Glimmers come from practising &mdash; fifteen minutes earns the day, and the longer you play
        the more you earn.
      </p>
    </div>,
    document.body,
  );
}
