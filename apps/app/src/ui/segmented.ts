/**
 * The keyboard half of a segmented control, as arithmetic.
 *
 * A radiogroup or a tablist is ONE tab stop: Tab lands on the chosen item and
 * the arrow keys walk the rest, wrapping at either end, with Home and End as
 * the shortcuts. Nineteen of these were hand-rolled across the app and none of
 * them did that — they announced "radio button, 1 of 3" and then Right arrow
 * did nothing, which to a screen-reader user is a control that is broken, not
 * one that is merely plain. The Hatchery's banner tabs were the one place the
 * arrows worked, and this is that logic lifted out so the component that now
 * owns every site (Segmented.tsx) and a module test can share it, since there
 * is no DOM harness here to press keys in.
 *
 * Kept free of React and the DOM on purpose: the decision is which INDEX to
 * move to, and that is all a test needs to hold.
 */

/** The keys the control answers; anything else is returned to the browser. */
const STEP: Record<string, 1 | -1> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

type Disabled = (index: number) => boolean;
const none: Disabled = () => false;

/**
 * Where a key press moves the selection from `current`, or `null` when the key
 * is not one of ours — the caller then leaves the event alone, so Tab and the
 * letters keep their meaning. Disabled items are stepped over, and when every
 * item is disabled there is nowhere to go, so that is `null` too.
 *
 * `current` may be -1 (nothing chosen yet, as on a form that has not been
 * answered): Right/Down then land on the first enabled item and Left/Up on the
 * last, which is where a wrap from either edge would have gone anyway.
 */
export function nextSegmentIndex(current: number, key: string, count: number, disabled: Disabled = none): number | null {
  if (count <= 0) return null;
  if (key === "Home") return firstEnabled(0, 1, count, disabled);
  if (key === "End") return firstEnabled(count - 1, -1, count, disabled);
  const step = STEP[key];
  if (step === undefined) return null;
  // From nowhere, a step in either direction enters from that edge.
  const from = current < 0 || current >= count ? (step === 1 ? -1 : count) : current;
  return firstEnabled((from + step + count) % count, step, count, disabled);
}

/**
 * The one item that Tab may land on. The chosen item, if it can take focus;
 * otherwise the first enabled one, so a group with nothing chosen (or whose
 * choice has since been disabled) still has a way in from the keyboard rather
 * than every item sitting at tabindex -1.
 */
export function tabbableSegmentIndex(selected: number, count: number, disabled: Disabled = none): number {
  if (selected >= 0 && selected < count && !disabled(selected)) return selected;
  return firstEnabled(0, 1, count, disabled) ?? -1;
}

/** The first enabled index at or after `start`, walking `step` with wrap. */
function firstEnabled(start: number, step: 1 | -1, count: number, disabled: Disabled): number | null {
  for (let hops = 0; hops < count; hops++) {
    const i = (((start + step * hops) % count) + count) % count;
    if (!disabled(i)) return i;
  }
  return null;
}
