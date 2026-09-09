/**
 * The line a form shows when a submit came back refused — and the announcement
 * that goes with it.
 *
 * A plain paragraph carrying the form-error class is silent to a screen reader.
 * The message
 * appears somewhere above the button, focus has not moved, and the button's own
 * label has just flipped from "…" back to what it said before — so nothing at all
 * is spoken. What that sounds like from the outside is a tap that missed, which
 * is answered by tapping again: the wrong class code is re-submitted, the taken
 * username is re-submitted, and the reason is never read out.
 *
 * `role="alert"` is an assertive live region, which is right here and only here:
 * these messages are the direct answer to something the person just did, they
 * replace each other rather than accumulating, and there is nowhere else for the
 * answer to be discovered.
 */
import type { CSSProperties, ReactNode } from "react";

export function FormError({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <p className="form-error" role="alert" style={style}>
      {children}
    </p>
  );
}
