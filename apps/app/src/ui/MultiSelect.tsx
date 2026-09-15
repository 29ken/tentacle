/**
 * Multi-select sibling of <Select>: same themed trigger + portaled M3 menu, but
 * each option toggles independently and the menu stays open so several picks can
 * be made in one go. Selected options reuse the [aria-selected] check styling
 * from styles.css §7. See Select.tsx for why we don't use a native control.
 *
 * Listbox semantics: trigger button (aria-haspopup/expanded), an
 * aria-multiselectable listbox, options with aria-selected, arrow-key
 * navigation, Space/Enter to toggle, Escape/outside-tap to dismiss. The trigger
 * is named from label + summary the same way, and for the same reason, as
 * Select's.
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { SelectOption } from "./Select.tsx";
import { tapLight } from "./haptics.ts";

export interface MultiSelectProps {
  /** The selected option values. */
  values: string[];
  options: SelectOption[];
  onChange: (values: string[]) => void;
  /** Trigger text when nothing is selected. */
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  /** Extra class(es) on the wrapper. */
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
}

interface MenuPos {
  left: number;
  top: number;
  minWidth: number;
  maxHeight: number;
  /** Menu opens upward (not enough room below the trigger). */
  up: boolean;
}

const INSET = 8; // keep the menu this far inside the viewport
const GAP = 4; // trigger → menu gap
const MAX_HEIGHT = 320;

export function MultiSelect({
  values,
  options,
  onChange,
  placeholder = "Select…",
  disabled,
  title,
  className,
  style,
  "aria-label": ariaLabel,
}: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const labelId = `${menuId}-label`;
  const valueId = `${menuId}-value`;

  const isSelected = useCallback((v: string) => values.includes(v), [values]);

  // Trigger label: selected options in option order, comma-joined.
  const summary = options
    .filter((o) => isSelected(o.value))
    .map((o) => o.label)
    .join(", ");

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setPos(null);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const first = options.findIndex((o) => isSelected(o.value));
    setActive(first >= 0 ? first : 0);
    setOpen(true);
  }, [disabled, options, isSelected]);

  // Toggle the option in/out of the set; the menu stays open for more picks.
  const toggle = useCallback(
    (opt: SelectOption) => {
      // Light, because the menu stays open and people tick several in a row.
      tapLight();
      onChange(
        isSelected(opt.value)
          ? values.filter((v) => v !== opt.value)
          : [...values, opt.value],
      );
    },
    [values, isSelected, onChange],
  );

  // Place the menu under (or above) the trigger once it's in the DOM.
  useLayoutEffect(() => {
    if (!open || pos) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const r = trigger.getBoundingClientRect();
    menu.style.minWidth = `${r.width}px`; // measure at final width
    const naturalH = menu.offsetHeight;
    const spaceBelow = window.innerHeight - r.bottom - GAP - INSET;
    const spaceAbove = r.top - GAP - INSET;
    const up = naturalH > spaceBelow && spaceAbove > spaceBelow;
    const maxHeight = Math.min(MAX_HEIGHT, Math.max(120, up ? spaceAbove : spaceBelow));
    const height = Math.min(naturalH, maxHeight);
    const left = Math.max(INSET, Math.min(r.left, window.innerWidth - INSET - menu.offsetWidth));
    const top = up ? r.top - GAP - height : r.bottom + GAP;
    setPos({ left, top, minWidth: r.width, maxHeight, up });
  }, [open, pos]);

  // Once placed: focus the listbox and bring the first selected option into view.
  useLayoutEffect(() => {
    if (!pos) return;
    const menu = menuRef.current;
    if (!menu) return;
    menu.focus({ preventScroll: true });
    (menu.querySelector('[aria-selected="true"]') as HTMLElement | null)?.scrollIntoView({
      block: "nearest",
    });
  }, [pos !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the keyboard-active option visible while navigating.
  useEffect(() => {
    if (!open) return;
    const el = menuRef.current?.querySelectorAll('[role="option"]')[active] as
      | HTMLElement
      | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  // Dismiss on outside tap, scroll elsewhere, or resize. The anchor includes a
  // wrapping <label> so a label tap toggles, not closes here and reopens.
  useEffect(() => {
    if (!open) return;
    const anchor = triggerRef.current?.closest("label") ?? triggerRef.current;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || anchor?.contains(t)) return;
      close(false);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      close(false);
    };
    const onResize = () => close(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close]);

  // If the control becomes disabled mid-flight, fold up.
  useEffect(() => {
    if (disabled && open) close(false);
  }, [disabled, open, close]);

  const onTriggerKeyDown = (e: ReactKeyboardEvent) => {
    if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      openMenu();
    }
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      close(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(options.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(options.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const o = options[active];
      if (o) toggle(o);
    }
  };

  return (
    <div className={className ? `select ${className}` : "select"} style={style}>
      <button
        ref={triggerRef}
        type="button"
        className="select-trigger"
        disabled={disabled}
        title={title === ariaLabel ? undefined : title}
        aria-labelledby={ariaLabel ? `${labelId} ${valueId}` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        {ariaLabel && (
          <span id={labelId} hidden>
            {ariaLabel}
          </span>
        )}
        <span id={valueId} className="select-value">
          {summary || placeholder}
        </span>
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className={pos?.up ? "select-menu up" : "select-menu"}
            role="listbox"
            aria-multiselectable="true"
            tabIndex={-1}
            aria-label={ariaLabel}
            aria-activedescendant={`${menuId}-${active}`}
            style={
              pos
                ? {
                    left: pos.left,
                    top: pos.top,
                    minWidth: pos.minWidth,
                    maxHeight: pos.maxHeight,
                  }
                : { visibility: "hidden", left: 0, top: 0 }
            }
            onKeyDown={onMenuKeyDown}
          >
            {options.map((o, i) => (
              <Fragment key={o.value}>
                {o.group && o.group !== options[i - 1]?.group && (
                  <div className="select-group-label">{o.group}</div>
                )}
                <div
                  id={`${menuId}-${i}`}
                  role="option"
                  aria-selected={isSelected(o.value)}
                  className={i === active ? "select-option active" : "select-option"}
                  onPointerMove={() => setActive(i)}
                  onClick={() => toggle(o)}
                >
                  {o.label}
                </div>
              </Fragment>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
