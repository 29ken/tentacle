import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Logo } from "../ui/Logo.tsx";
import { useTf } from "../i18n.ts";

const HOLD_MS = 1500; // fully shown before it starts leaving
const FADE_MS = 420; // fade-out duration — keep in sync with .welcomeback-out in styles.css

/**
 * A brief full-screen greeting shown once, right after a successful sign-in, as
 * the home screen takes over. It auto-dismisses after a beat, and a tap skips it.
 * Portaled to <body> (like Welcome/Tour) so a transformed ancestor can't hijack
 * the fixed layer. Motion degrades to a near-instant fade under
 * prefers-reduced-motion (handled in styles.css).
 */
export function WelcomeBack({ name, onDone }: { name: string; onDone: () => void }) {
  const tf = useTf();
  const [leaving, setLeaving] = useState(false);
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  // Start the fade-out, then hand control to the app once it's done — guarded so
  // the auto-dismiss timer and a tap can't both fire the handoff.
  const close = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    setLeaving(true);
    window.setTimeout(() => onDoneRef.current(), FADE_MS);
  }, []);

  useEffect(() => {
    const hold = window.setTimeout(close, HOLD_MS);
    return () => window.clearTimeout(hold);
  }, [close]);

  return createPortal(
    <div
      className={["welcomeback-layer", leaving ? "is-leaving" : ""].join(" ")}
      onClick={close}
      role="status"
      aria-label={tf("Welcome back, {name}", { name })}
    >
      <div className="welcomeback-card">
        <span className="welcomeback-logo">
          <Logo size={72} />
        </span>
        <span className="welcomeback-eyebrow">Welcome back</span>
        <strong className="welcomeback-name">{name}</strong>
      </div>
    </div>,
    document.body,
  );
}
