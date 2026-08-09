/**
 * "Your Inky" — the customization sheet. Colour, and a face built from parts:
 * eyes, mouth, cheeks, a hat and an extra, mixed and matched.
 *
 * Deliberately not a shop: nothing here is priced, timed, or randomised.
 * Everything is unlocked from the first visit.
 *
 * Colour and a built face cannot combine yet — the parts need the FACELESS
 * render to sit on and that exists in black only, so choosing a part shows him
 * in black. See parts.ts.
 */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../../ui/icons.tsx";
import { selectionChanged, tapLight } from "../../ui/haptics.ts";
import { InkyImage, useInkyLooks } from "./InkyHero.tsx";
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

/** One row of parts. `optional` adds a "None" tile — a hat can be taken off. */
function PartRow({
  label,
  kind,
  slot,
  options,
  optional = false,
}: {
  label: string;
  kind: Kind;
  slot: keyof Face;
  options: PartOption[];
  optional?: boolean;
}) {
  const chosen = useInkyLook((s) => s.face[slot]);
  const setPart = useInkyLook((s) => s.setPart);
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
        {options.map((o) => (
          <button
            key={o.id}
            role="radio"
            aria-checked={chosen === o.id}
            className={["ink-part", chosen === o.id ? "is-on" : ""].join(" ")}
            onClick={() => {
              selectionChanged();
              setPart(slot, o.id);
            }}
          >
            <img className="ink-part-art" src={partThumb(kind, o.id)} alt="" draggable={false} />
            <span className="ink-part-name">{o.name}</span>
          </button>
        ))}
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
      <PartRow label="Hat" kind="hat" slot="hat" options={HAT_PARTS} optional />
      <PartRow label="Extras" kind="cos" slot="cosmetic" options={COSMETIC_PARTS} optional />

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
        {built && <p className="den-hint">A face you build comes in black for now.</p>}
      </section>
    </div>,
    document.body,
  );
}
