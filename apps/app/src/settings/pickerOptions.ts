/**
 * The class an item of the skin or layout picker wears.
 *
 * Both pickers are the shared segmented control (ui/Segmented.tsx) dressed as a
 * list of cards, and the control marks the chosen item with `is-selected` and
 * nothing else — the pill strip is styled on that, the cards are not. Their CSS
 * keys on `skin-option-active` / `lay-option-active`, spelled that way since
 * before the control existed, so the chosen card gets its `-active` class from
 * here and the screen does not change when the site moves over. Pure so a test
 * can hold the one thing that matters: the active class is present exactly when
 * the item is the chosen one, and never as a stray trailing space that would
 * make a class list compare unequal.
 */
export function optionClass(base: string, active: boolean): string {
  return active ? `${base} ${base}-active` : base;
}
