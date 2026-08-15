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
import { InkyImage, useInkyLooks } from "./InkyHero.tsx";
import { partKey, pickerOrder, priceOf, useGlimmers } from "./glimmers.ts";
import { useGlimmerBalance } from "./useGlimmerBalance.ts";
import { COLORWAYS, useInkyLook } from "./useInkyLook.ts";
import {
  CHEEK_PARTS,
  COSMETIC_PARTS,
  EYE_PARTS,
  HAT_PARTS,
  MOUTH_PARTS,
  isCustomised,
  partThumb,
  type Face,
  type PartOption,
} from "./parts.ts";

type Kind = "eye" | "mouth" | "cheek" | "hat" | "cos";
/** Colour is a category like any other here, but its tiles are dots, not art. */
type Tab = Kind | "color";

interface PartCat {
  tab: Kind;
  label: string;
  slot: keyof Face;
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
 * The options for one category: every tile is the art, ordered yours-first.
 *
 * Every slot is priced now — the free look is the one he arrives in, and the
 * table simply has no price for those (see PRICES), so they fall out as owned
 * without a special case here.
 */
function PartGrid({ cat, balance }: { cat: PartCat; balance: number }) {
  const chosen = useInkyLook((s) => s.face[cat.slot]);
  const setPart = useInkyLook((s) => s.setPart);
  const unlocked = useGlimmers((s) => s.unlocked);
  const buy = useGlimmers((s) => s.buy);
  const keyOf = (id: string) => partKey(cat.tab, id);
  // free, bought, or already being worn — a look never undresses itself
  const owns = (id: string) => priceOf(keyOf(id)) === 0 || unlocked.includes(keyOf(id)) || chosen === id;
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
        return (
          <button
            key={o.id}
            role="radio"
            aria-checked={chosen === o.id}
            aria-label={owned ? o.name : `${o.name} — ${price} glimmers`}
            className={[
              "ink-part",
              chosen === o.id ? "is-on" : "",
              owned ? "" : afford ? "is-locked" : "is-locked is-dear",
            ].join(" ")}
            onClick={() => {
              if (owned) {
                selectionChanged();
                setPart(cat.slot, o.id);
                return;
              }
              if (!buy(keyOf(o.id), balance)) return; // not enough yet
              notifySuccess();
              setPart(cat.slot, o.id); // wear it the moment it's yours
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
function ColorGrid({ balance }: { balance: number }) {
  const colorway = useInkyLook((s) => s.colorway);
  const setColorway = useInkyLook((s) => s.setColorway);
  const unlocked = useGlimmers((s) => s.unlocked);
  const buy = useGlimmers((s) => s.buy);
  const keyOf = (id: string) => partKey("color", id);
  const owns = (id: string) => priceOf(keyOf(id)) === 0 || unlocked.includes(keyOf(id)) || colorway === id;
  return (
    <div className="ink-parts" role="radiogroup" aria-label="Colour">
      {pickerOrder(COLORWAYS, owns, keyOf).map((c) => {
        const owned = owns(c.id);
        const price = priceOf(keyOf(c.id));
        const afford = balance >= price;
        return (
          <button
            key={c.id}
            role="radio"
            aria-checked={colorway === c.id}
            aria-label={owned ? c.name : `${c.name} — ${price} glimmers`}
            className={[
              "ink-part",
              colorway === c.id ? "is-on" : "",
              owned ? "" : afford ? "is-locked" : "is-locked is-dear",
            ].join(" ")}
            style={{ ["--sw" as string]: c.swatch }}
            onClick={() => {
              if (owned) {
                selectionChanged();
                setColorway(c.id);
                return;
              }
              if (!buy(keyOf(c.id), balance)) return; // not enough yet
              notifySuccess();
              setColorway(c.id); // wear it the moment it's yours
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
  const colorway = useInkyLook((s) => s.colorway);
  const face = useInkyLook((s) => s.face);
  const resetFace = useInkyLook((s) => s.resetFace);
  const look = useInkyLooks();
  const built = isCustomised(face);
  const [tab, setTab] = useState<Tab>("eye");
  const cat = PART_CATS.find((c) => c.tab === tab) ?? null;
  const swatch = COLORWAYS.find((c) => c.id === colorway)?.swatch ?? "#23272d";

  // The balance is derived, never banked: what practice has earned, less what
  // you have spent. Nothing to reconcile, and it is retroactive for free. The
  // same hook feeds the purse on the home corner, so the two always agree.
  const balance = useGlimmerBalance();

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

      {/* him, wearing whatever is currently chosen */}
      <div className="ink-cust-stage">
        <InkyImage className="ink-cust-preview" src={look.src} parts={look.parts} />
        {built && (
          <button
            className="ink-cust-reset"
            onClick={() => {
              tapLight();
              resetFace();
            }}
          >
            Reset face
          </button>
        )}
      </div>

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
        {cat ? <PartGrid cat={cat} balance={balance} /> : <ColorGrid balance={balance} />}
      </section>

      <p className="den-hint">
        Glimmers come from practising &mdash; fifteen minutes earns the day, and the longer you play
        the more you earn.
      </p>
    </div>,
    document.body,
  );
}
