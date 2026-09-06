/**
 * Where Tab should land inside a modal dialog (pure, unit-tested; the DOM
 * wiring lives in useFocusTrap.ts).
 *
 * `role="dialog" aria-modal="true"` tells a screen reader the rest of the page
 * is inert, but it does nothing to the Tab ring: one Tab past the last control
 * lands on the screen the dialog covers, where the focus outline is hidden
 * under a full-screen overlay and the next Return presses a button nobody can
 * see. Only the two ends of the ring need moving — the browser's own order is
 * right everywhere in between.
 */

/**
 * The stop a Tab must be redirected to, or null when the browser's own order
 * already keeps focus inside. `items` is the dialog's focusable elements in tab
 * order; `current` is the focused one, or null when focus has left the dialog.
 */
export function nextTrapStop<T>(items: readonly T[], current: T | null, shift: boolean): T | null {
  if (items.length === 0) return null; // nothing to hold — the caller swallows the Tab
  const last = items[items.length - 1];
  const i = current === null ? -1 : items.indexOf(current);
  if (i === -1) return shift ? last : items[0]; // focus is outside — pull it back in
  if (shift && i === 0) return last; // off the top — wrap to the end
  if (!shift && i === items.length - 1) return items[0]; // off the end — wrap to the top
  return null;
}
