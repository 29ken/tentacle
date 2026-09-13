import { useAnnouncement } from "./announcer.ts";

/**
 * The app's one live region (see ui/announcer.ts for why there is exactly one
 * and why it is never unmounted). Rendered at the app root, outside <App/>, so
 * a page turn cannot take it out of the tree — the moment it left, the next
 * announcement would be the "region that appears already filled" this exists to
 * avoid. Visually hidden, not display:none: a hidden-from-layout node is hidden
 * from the accessibility tree too.
 *
 * The parts are keyed on the sequence so a repeat is a fresh node, and
 * aria-atomic makes the reader speak the whole set rather than the one span it
 * noticed change.
 */
export function LiveAnnouncer() {
  const { parts, seq } = useAnnouncement();
  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {parts.map((p, i) => (
        <span key={`${seq}:${i}`}>{p}</span>
      ))}
    </div>
  );
}
