/**
 * "Your Inky" — the customization sheet. Colourways and expressions, both
 * free and both instant: the tint is a blend over the existing renders, so
 * every colour costs nothing but a swatch, and the expressions are his own
 * photographs.
 *
 * Deliberately not a shop: nothing here is priced, timed, or randomised.
 * (Accessories will be the earned axis — unlocked by the den's honors, so
 * practice visibly dresses him.)
 */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../../ui/icons.tsx";
import { selectionChanged, tapLight } from "../../ui/haptics.ts";
import { FACE_SPRITE, INKY_DEFAULT, InkyImage } from "./InkyHero.tsx";
import { COLORWAYS, FACES, useInkyLook } from "./useInkyLook.ts";

export function InkyCustomize({ onClose }: { onClose: () => void }) {
  const { colorway, face, setColorway, setFace } = useInkyLook();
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
        <InkyImage className="ink-cust-preview" src={face === "normal" ? INKY_DEFAULT : FACE_SPRITE[face]} />
      </div>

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
              style={{ ["--sw" as string]: c.tint ?? "#23272d" }}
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

      <section className="ink-cust-section" aria-label="Expression">
        <span className="sk-label">Expression</span>
        <div className="ink-cust-faces" role="radiogroup" aria-label="Expression">
          {FACES.map((f) => (
            <button
              key={f.id}
              role="radio"
              aria-checked={face === f.id}
              className={["ink-face-opt", face === f.id ? "is-on" : ""].join(" ")}
              onClick={() => {
                selectionChanged();
                setFace(f.id);
              }}
            >
              <img src={FACE_SPRITE[f.id]} alt="" aria-hidden="true" />
              <span>{f.name}</span>
            </button>
          ))}
        </div>
      </section>

      <p className="den-hint">Accessories unlock with the den's honors.</p>
    </div>,
    document.body,
  );
}
