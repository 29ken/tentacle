/**
 * The one segmented control — every either/or strip, every tab rail, every
 * "pick one of these" grid comes through here.
 *
 * What it owes a screen reader is the WAI-ARIA radiogroup / tablist pattern in
 * full, because saying half of it is worse than none: a row of buttons that
 * announces "radio button, 1 of 3" promises that the arrow keys will move
 * between them, and a user who presses Right and gets nothing concludes the
 * control is broken. So:
 *   · ONE tab stop — only the chosen item has tabindex 0 (roving tabindex);
 *   · Left/Right and Up/Down move the selection AND the focus, wrapping;
 *   · Home/End jump to the ends; disabled items are stepped over;
 *   · Space/Enter select the focused item — native <button> behaviour, kept;
 *   · aria-checked on a radio, aria-selected (and aria-controls when the
 *     option names its panel) on a tab.
 * The arithmetic lives in segmented.ts, where a module test can press every
 * key; this file is the wiring.
 *
 * Looks: NOTHING here decides how it looks. The group wears `className` (or
 * the pill strip, `.segmented`, when none is given) and every item wears
 * `segmented-item`, `is-selected` when chosen, plus whatever class the option
 * asks for — so the Inky parts grid, the Hatchery's art tabs and the Settings
 * strip all keep their own CSS and only share the keyboard. A migrating site
 * passes the exact class string its <div> had and its item class on each
 * option, and the screen does not change.
 *
 * Haptics and announcements stay with the caller's onChange: a tab ticks, a
 * try-on says what he is wearing, a tuning reference says nothing, and this
 * component cannot know which it is.
 */
import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { nextSegmentIndex, tabbableSegmentIndex } from "./segmented.ts";

export interface SegmentedOption<K extends string> {
  key: K;
  label: ReactNode;
  /** Spoken instead of the label — for art tiles, or a label that says more than its text. */
  ariaLabel?: string;
  disabled?: boolean;
  /** tablist only: the id of the panel this tab shows, for aria-controls. */
  panelId?: string;
  /** The item's own id, so a panel's aria-labelledby can name its tab. */
  id?: string;
  /** Extra classes on the item — its visual kind (`ink-part`) and its states (`is-locked`). */
  className?: string;
  /** Per-item custom properties — a swatch, a banner's tint. */
  style?: CSSProperties;
}

export interface SegmentedProps<K extends string> {
  /** "radiogroup" (the default) for a setting; "tablist" when the choice swaps a panel. */
  role?: "radiogroup" | "tablist";
  /** The chosen key. `null` means nothing chosen yet — a form question still open. */
  value: K | null;
  onChange: (key: K) => void;
  options: readonly SegmentedOption<K>[];
  /** aria-label for the group. */
  label: string;
  /** Applied to the group in place of the default `segmented` strip — pass the
   *  whole class string, `"segmented acct-tabs"` included, to keep the strip. */
  className?: string;
  size?: "sm" | "md";
}

export function Segmented<K extends string>({
  role = "radiogroup",
  value,
  onChange,
  options,
  label,
  className,
  size = "md",
}: SegmentedProps<K>) {
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = options.findIndex((o) => o.key === value);
  const disabledAt = (i: number) => options[i]?.disabled === true;
  const tabbable = tabbableSegmentIndex(selected, options.length, disabledAt);
  const itemRole = role === "tablist" ? "tab" : "radio";

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const to = nextSegmentIndex(from, e.key, options.length, disabledAt);
    if (to === null) return;
    e.preventDefault();
    // Focus first, selection second: the button already exists, and moving
    // focus before the re-render means the roving tabindex catches up to where
    // the focus already is rather than the other way round.
    items.current[to]?.focus();
    if (to !== selected) onChange(options[to].key);
  };

  return (
    <div role={role} aria-label={label} className={[className ?? "segmented", size === "sm" ? "is-sm" : ""].join(" ").trim()}>
      {options.map((o, i) => {
        const on = i === selected;
        return (
          <button
            key={o.key}
            ref={(el) => {
              items.current[i] = el;
            }}
            type="button"
            role={itemRole}
            id={o.id}
            aria-label={o.ariaLabel}
            aria-checked={itemRole === "radio" ? on : undefined}
            aria-selected={itemRole === "tab" ? on : undefined}
            aria-controls={itemRole === "tab" ? o.panelId : undefined}
            disabled={o.disabled}
            tabIndex={i === tabbable ? 0 : -1}
            className={["segmented-item", o.className ?? "", on ? "is-selected" : ""].join(" ").trim()}
            style={o.style}
            onKeyDown={(e) => onKeyDown(e, i)}
            // Always forwarded, chosen or not: pressing what is already chosen
            // is how the Inky grid takes a try-on off, and a caller that wants
            // idempotence gets it for free from its own setter.
            onClick={() => onChange(o.key)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
