/**
 * "Your Inky" — the customization sheet, and the only place glimmers are spent.
 *
 * His FACE is free: eyes, mouth, cheeks and colour cost nothing and always
 * have, so a new player can look like themselves on the first visit. The hats
 * and extras are the earned axis — bought with glimmers, which come from
 * practice and practice alone (the den's treasures are prestige, not money).
 *
 * Never a shop in the bad sense: nothing is priced in money, timed, or
 * randomised, and an accessory bought is owned forever.
 *
 * Anything already being worn keeps working whatever the wallet says — the
 * gate is on CHOOSING, not on rendering, so nobody's Inky is undressed by an
 * update.
 */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../../ui/icons.tsx";
import { notifySuccess, selectionChanged, tapLight } from "../../ui/haptics.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { InkyImage, useInkyLooks } from "./InkyHero.tsx";
import { balanceOf, priceOf, spentGlimmers, useGlimmers } from "./glimmers.ts";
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

/** One row of parts. `optional` adds a "None" tile — a hat can be taken off.
 *  `priced` makes the row earned: locked tiles show what they cost. */
function PartRow({
  label,
  kind,
  slot,
  options,
  optional = false,
  priced = false,
  balance = 0,
}: {
  label: string;
  kind: Kind;
  slot: keyof Face;
  options: PartOption[];
  optional?: boolean;
  priced?: boolean;
  balance?: number;
}) {
  const chosen = useInkyLook((s) => s.face[slot]);
  const setPart = useInkyLook((s) => s.setPart);
  const unlocked = useGlimmers((s) => s.unlocked);
  const buy = useGlimmers((s) => s.buy);
  return (
    <section className="ink-cust-section" aria-label={label}>
      <span className="sk-label">{label}</span>
      <div className="ink-parts" role="radiogroup" aria-label={label}>
        {optional && (
          <button
            role="radio"
            aria-checked={chosen === null}
            className={["ink-part", chosen === null ? "is-on" : ""].join(" ")}
            onClick={() => {
              selectionChanged();
              setPart(slot, null);
            }}
          >
            <span className="ink-part-none" aria-hidden="true" />
            <span className="ink-part-name">None</span>
          </button>
        )}
        {options.map((o) => {
          // worn already counts as yours, whatever the ledger says
          const owned = !priced || unlocked.includes(o.id) || chosen === o.id;
          const price = priceOf(o.id);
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
                  setPart(slot, o.id);
                  return;
                }
                if (!buy(o.id, balance)) return; // not enough yet
                notifySuccess();
                setPart(slot, o.id); // wear it the moment it's yours
              }}
            >
              <img className="ink-part-art" src={partThumb(kind, o.id)} alt="" draggable={false} />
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
    </section>
  );
}

export function InkyCustomize({ onClose }: { onClose: () => void }) {
  const colorway = useInkyLook((s) => s.colorway);
  const setColorway = useInkyLook((s) => s.setColorway);
  const face = useInkyLook((s) => s.face);
  const resetFace = useInkyLook((s) => s.resetFace);
  const look = useInkyLooks();
  const built = isCustomised(face);

  // The balance is derived, never banked: what practice has earned, less what
  // you have spent. Nothing to reconcile, and it is retroactive for free.
  const totals = useStudioSession((s) => s.totals);
  const unlocked = useGlimmers((s) => s.unlocked);
  // the testing panel dials what practice has earned; spending still comes off
  // it, so locked, affordable and just-out-of-reach all behave normally
  const preview = usePreviewStats();
  const balance = preview.on
    ? preview.glimmers - spentGlimmers(unlocked)
    : balanceOf(totals, unlocked);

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

      <PartRow label="Eyes" kind="eye" slot="eyes" options={EYE_PARTS} />
      <PartRow label="Mouth" kind="mouth" slot="mouth" options={MOUTH_PARTS} />
      <PartRow label="Cheeks" kind="cheek" slot="cheeks" options={CHEEK_PARTS} />
      <PartRow label="Hat" kind="hat" slot="hat" options={HAT_PARTS} optional priced balance={balance} />
      <PartRow
        label="Extras"
        kind="cos"
        slot="cosmetic"
        options={COSMETIC_PARTS}
        optional
        priced
        balance={balance}
      />

      <section className="ink-cust-section" aria-label="Colour">
        <span className="sk-label">Colour</span>
        <div className="ink-cust-swatches" role="radiogroup" aria-label="Colour">
          {COLORWAYS.map((c) => (
            <button
              key={c.id}
              role="radio"
              aria-checked={colorway === c.id}
              aria-label={c.name}
              className={["ink-swatch", colorway === c.id ? "is-on" : ""].join(" ")}
              style={{ ["--sw" as string]: c.swatch }}
              onClick={() => {
                selectionChanged();
                setColorway(c.id);
              }}
            >
              <span className="ink-swatch-dot" />
              <span className="ink-swatch-name">{c.name}</span>
            </button>
          ))}
        </div>
      </section>

      <p className="den-hint">
        Glimmers come from practising &mdash; fifteen minutes earns the day, and the longer you play
        the more you earn.
      </p>
    </div>,
    document.body,
  );
}
