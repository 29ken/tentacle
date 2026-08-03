import type { ReactNode } from "react";

/**
 * The shared "there's nothing here yet" block.
 *
 * The app had four of these and they didn't agree: the notifications inbox got
 * a round icon chip over centred copy, while the library, the home feed and the
 * studio summary got a bare <p class="hint"> — which reads less like a designed
 * state and more like the screen failed to load. This is the notifications one,
 * generalised, so an empty screen looks deliberate wherever you hit it.
 *
 * `icon` takes any of the 24px glyphs from icons.tsx; it sits in the chip styled
 * by `.empty-state-icon`. Pass the icon for the thing that's missing (a book for
 * an empty library, a magnifier for a search that found nothing) — the glyph is
 * what makes the state legible before the sentence is read.
 *
 * `actions` is the way out. An empty state that only explains is a dead end;
 * where there's an obvious next step, put the button here.
 */
export function EmptyState({
  icon,
  children,
  actions,
  className,
}: {
  /** A 24px glyph from icons.tsx, shown in the round chip. Optional. */
  icon?: ReactNode;
  /** The explanation. Rendered as the standard .hint paragraph. */
  children: ReactNode;
  /** Buttons offering the way out of the empty state. Optional. */
  actions?: ReactNode;
  /** Extra classes for callers that still need a positioning hook. */
  className?: string;
}) {
  return (
    <div className={["empty-state", className ?? ""].join(" ").trim()}>
      {icon && (
        <span className="empty-state-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <p className="hint">{children}</p>
      {actions && <div className="empty-state-actions">{actions}</div>}
    </div>
  );
}
