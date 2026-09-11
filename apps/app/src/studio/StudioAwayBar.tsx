import { useEffect } from "react";
import { useSessionLock } from "../state/useSessionLock.ts";
import { awayLabel } from "./studioShield.ts";

/** How long the note stays up before it takes itself away. */
const SHOW_MS = 8000;

/**
 * The shield's half of the return trip: a one-line note saying how long the
 * player was in another app, and that the practice clock waited.
 *
 * Without it the shield is invisible from inside the app — background time has
 * never been billed, so the only evidence a detour cost anything is a total
 * that quietly doesn't add up. It borrows LockPrompt's banner styling: same
 * shape, same place, and the two can't collide (LockPrompt only shows while the
 * lock is *failing to engage*, and only while the app is in front of you).
 */
export function StudioAwayBar() {
  const awayMs = useSessionLock((s) => s.awayMs);
  const setAwayMs = useSessionLock((s) => s.setAwayMs);

  useEffect(() => {
    if (awayMs <= 0) return;
    const t = setTimeout(() => setAwayMs(0), SHOW_MS);
    return () => clearTimeout(t);
  }, [awayMs, setAwayMs]);

  if (awayMs <= 0) return null;

  return (
    <div className="lock-prompt" role="status">
      <div className="lock-prompt-body">
        <strong>Welcome back</strong>
        {/* The sentence and the duration are separate text nodes on purpose: the
            DOM translator matches whole nodes, so a sentence with the reading
            spliced into it would only ever half-translate (see i18n.ts). */}
        <span>The practice clock paused while you were in another app.</span>
        <span className="lock-prompt-help">{awayLabel(awayMs)}</span>
      </div>
      <button className="lock-prompt-x" onClick={() => setAwayMs(0)} aria-label="Dismiss">
        ✕
      </button>
    </div>
  );
}
